// backend/src/routes/users.routes.ts - User Routes
import { Router, Request, Response, NextFunction } from 'express';
import { usersController } from '../api/controllers/UsersController.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { requireAdmin } from '../middleware/admin.middleware.js';
import { validateBody } from '../middleware/validation.middleware.js';
import { updateProfileBody } from '../schemas/validation.schemas.js';
import { AuthenticatedRequest } from '../types/auth.types.js';
import { UserRepository } from '../repositories/user.repository.js';
import { rateLimit } from '../middleware/rate-limit.middleware.js';
import { AppError } from '../utils/AppError.js';
import { auditLog } from '../services/auditLog.service.js';
import { pool } from '../config/db.js';

const router = Router();
const userRepository = new UserRepository();
const exportRateLimiter = rateLimit({ windowMs: 60_000, max: 5, keyBy: 'ip' });

/**
 * Middleware: reject suspended users on any authenticated request (issue #37)
 */
async function rejectSuspended(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) return next();
  const user = await userRepository.findById(req.user.userId);
  if (user && !user.isActive) {
    res.status(403).json({
      success: false,
      error: { code: 'ACCOUNT_SUSPENDED', message: 'Your account has been suspended' },
    });
    return;
  }
  next();
}

/**
 * @swagger
 * /api/users/me:
 *   get:
 *     summary: Get authenticated user's full profile
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Full user profile
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Account suspended
 */
router.get('/me', requireAuth, rejectSuspended, usersController.getMyProfile.bind(usersController));

/**
 * @swagger
 * /api/users/me:
 *   patch:
 *     summary: Update authenticated user's profile
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               username:
 *                 type: string
 *                 minLength: 3
 *                 maxLength: 30
 *                 pattern: '^[a-zA-Z0-9_]+$'
 *               avatarUrl:
 *                 type: string
 *                 format: uri
 *               walletAddress:
 *                 type: string
 *     responses:
 *       200:
 *         description: Updated user profile
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       409:
 *         description: Username already taken
 */
router.patch(
  '/me',
  requireAuth,
  rejectSuspended,
  validateBody(updateProfileBody),
  usersController.updateMyProfile.bind(usersController)
);

/**
 * @swagger
 * /api/users/me:
 *   delete:
 *     summary: Delete the authenticated user's account
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Account deleted
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: User not found
 */
router.delete('/me', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  let client: Awaited<ReturnType<typeof pool.connect>> | undefined;
  try {
    const userId = (req as unknown as Record<string, unknown>).userId;
    if (typeof userId !== 'string') throw AppError.unauthorized('Authentication required');

    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [userId],
    );
    if (rows.length === 0) throw AppError.notFound('User not found');

    const { rows: deletedUsers } = await client.query(
      `UPDATE users
       SET deleted_at = NOW(), updated_at = NOW(), session_version = COALESCE(session_version, 0) + 1
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING deleted_at`,
      [userId],
    );
    if (deletedUsers.length === 0) throw AppError.notFound('User not found');

    await auditLog.write({
      adminId: null,
      action: 'user_delete',
      targetId: userId,
      beforeState: { deleted_at: null },
      afterState: { deleted_at: deletedUsers[0].deleted_at },
    }, client);
    await client.query('COMMIT');

    res.status(200).json({ success: true, message: 'Account deleted successfully' });
  } catch (err) {
    if (client) await client.query('ROLLBACK');
    next(err);
  } finally {
    client?.release();
  }
});

/**
 * @swagger
 * /api/users:
 *   get:
 *     summary: List all users (admin only)
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *       - in: query
 *         name: role
 *         schema:
 *           type: string
 *           enum: [BEGINNER, ADVANCED, EXPERT, LEGENDARY]
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, suspended]
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Paginated user list
 *       403:
 *         description: Admin access required
 */
router.get('/', requireAuth, requireAdmin, usersController.listUsers.bind(usersController));

/**
 * @swagger
 * /api/users/{id}/suspend:
 *   patch:
 *     summary: Suspend a user account (admin only)
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: User suspended
 *       404:
 *         description: User not found
 *       403:
 *         description: Admin access required
 */
router.patch('/:id/suspend', requireAuth, requireAdmin, usersController.suspendUser.bind(usersController));

/**
 * @swagger
 * /api/users/{id}/role:
 *   patch:
 *     summary: Update user role (admin only)
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               role:
 *                 type: string
 *                 enum: [BEGINNER, ADVANCED, EXPERT, LEGENDARY]
 *     responses:
 *       200:
 *         description: Role updated
 *       400:
 *         description: Invalid role
 *       404:
 *         description: User not found
 */
router.patch('/:id/role', requireAuth, requireAdmin, usersController.updateRole.bind(usersController));

/**
 * @swagger
 * /api/users/{address}/history/export:
 *   get:
 *     summary: Export user transaction and betting history as CSV or JSON audit report
 *     tags: [Users]
 *     parameters:
 *       - in: path
 *         name: address
 *         required: true
 *         schema:
 *           type: string
 *         description: Stellar G... wallet address
 *       - in: query
 *         name: format
 *         schema:
 *           type: string
 *           enum: [csv, json]
 *           default: csv
 *         description: Output format (csv or json)
 *       - in: query
 *         name: startDate
 *         schema:
 *           type: string
 *           format: date-time
 *         description: ISO 8601 start date
 *       - in: query
 *         name: endDate
 *         schema:
 *           type: string
 *           format: date-time
 *         description: ISO 8601 end date
 *     responses:
 *       200:
 *         description: Streamed audit report file (CSV or JSON)
 *       400:
 *         description: Invalid address or parameter format
 *       429:
 *         description: Rate limit exceeded (maximum 5 export requests per minute per IP)
 */
router.get('/:address/history/export', exportRateLimiter, usersController.exportHistory.bind(usersController));

/**
 * @swagger
 * /api/users/{id}:
 *   get:
 *     summary: Get public user profile
 *     tags: [Users]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Public user profile
 *       404:
 *         description: User not found
 */
router.get('/:id', usersController.getProfile.bind(usersController));

export default router;
