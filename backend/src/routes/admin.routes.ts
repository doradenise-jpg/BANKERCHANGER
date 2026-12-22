import { Router, Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/AppError';
import { flagDispute, investigateDispute, cancelMarket, resolveDispute, listDisputes, processRefunds, bulkPause, bulkCancel } from '../api/controllers/AdminController';
import {
  logExportAudit,
  parseUserExportColumns,
  streamRegisteredUsersExport,
  streamUsersExport,
  streamTradesExport,
  streamTreasuryExport,
  buildTradesCsv,
} from '../services/export.service';
import { sendExportReadyEmail } from '../services/email.service';
import { flushOracleWhitelistCache } from '../oracle/OracleService';
import { requireAdmin } from '../middleware/requireAdminJwt.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { auditLog } from '../services/auditLog.service';
import { pool } from '../config/db';

const router = Router();
const userExportRateLimit = rateLimit({
  windowMs: 60_000,
  max: 5,
  keyBy: 'userId',
  keyPrefix: 'admin-user-export',
});

/**
 * POST /api/admin/webhooks/:id/retry
 * Requeue a permanently failed webhook delivery.
 */
router.post('/webhooks/:id/retry', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (
      !/^[1-9]\d*$/.test(req.params.id) ||
      req.params.id.length > 19 ||
      (req.params.id.length === 19 && req.params.id > '9223372036854775807')
    ) {
      throw AppError.badRequest('Webhook delivery id must be a positive integer');
    }
    const { rows } = await pool.query(
      `UPDATE webhook_deliveries
          SET status = 'pending', retry_count = 0, next_attempt_at = NOW(),
              locked_at = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'failed'
        RETURNING id, webhook_id, event_type, status, attempt_count, next_attempt_at`,
      [req.params.id],
    );
    if (rows.length === 0) {
      throw AppError.notFound('Failed webhook delivery not found');
    }
    res.status(202).json({ success: true, data: rows[0] });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * tags:
 *   name: Admin
 *   description: Admin-only operations
 */

/**
 * @swagger
 * /admin/disputes:
 *   get:
 *     summary: List all disputes (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of disputes
 *       401:
 *         description: Unauthorized
 */
router.get('/disputes', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await listDisputes(req, res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/dispute/{market_id}:
 *   post:
 *     summary: Dispute a resolved market (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: market_id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Market disputed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [tx_hash]
 *               properties:
 *                 tx_hash:
 *                   type: string
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Admin role required
 *       400:
 *         description: Market is not resolved
 */
router.post('/dispute/:market_id', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await flagDispute(req, res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/dispute/{market_id}/investigate:
 *   post:
 *     summary: Mark a dispute as under investigation (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: market_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Dispute under investigation
 *       401:
 *         description: Unauthorized
 */
router.post('/dispute/:market_id/investigate', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await investigateDispute(req, res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/cancel/{market_id}/refunds:
 *   post:
 *     summary: Process refunds for a cancelled market (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: market_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Refunds processed
 *       401:
 *         description: Unauthorized
 */
router.post('/cancel/:market_id/refunds', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await processRefunds(req, res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/resolve-dispute/{market_id}:
 *   post:
 *     summary: Resolve a dispute for a market (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: market_id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [totp_code, outcome]
 *             properties:
 *               totp_code:
 *                 type: string
 *                 pattern: '^[0-9]{6}$'
 *               outcome:
 *                 type: string
 *                 enum: [fighter_a, fighter_b, draw, no_contest]
 *     responses:
 *       200:
 *         description: Dispute resolved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [tx_hash]
 *               properties:
 *                 tx_hash:
 *                   type: string
 *       401:
 *         description: Unauthorized or invalid TOTP code
 *       403:
 *         description: Admin role required
 *       400:
 *         description: Invalid outcome or market state
 */
router.post('/resolve-dispute/:market_id', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await resolveDispute(req, res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/cancel/{market_id}:
 *   post:
 *     summary: Cancel an open or locked market (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: market_id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Market cancelled
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [tx_hash]
 *               properties:
 *                 tx_hash:
 *                   type: string
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Admin role required
 *       400:
 *         description: Market is not open or locked
 */
router.post('/cancel/:market_id', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await cancelMarket(req, res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/markets/bulk-pause:
 *   post:
 *     summary: Pause multiple markets (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [marketIds]
 *             properties:
 *               marketIds:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Markets paused
 *       401:
 *         description: Unauthorized
 */
router.post('/markets/bulk-pause', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try { await bulkPause(req, res); } catch (err) { next(err); }
});

/**
 * @swagger
 * /admin/markets/bulk-cancel:
 *   post:
 *     summary: Cancel multiple markets (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [marketIds]
 *             properties:
 *               marketIds:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Markets cancelled
 *       401:
 *         description: Unauthorized
 */
router.post('/markets/bulk-cancel', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try { await bulkCancel(req, res); } catch (err) { next(err); }
});

/**
 * @swagger
 * /admin/users/export:
 *   get:
 *     summary: Stream selected user data as CSV (admin only)
 *     operationId: exportRegisteredUsers
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: columns
 *         schema:
 *           type: string
 *           example: email,wallet,created_at,bet_count
 *         description: Comma-separated subset of email, wallet, created_at, and bet_count.
 *     responses:
 *       200:
 *         description: CSV file stream
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *       400:
 *         description: Invalid columns
 *       401:
 *         description: Unauthorized
 *       413:
 *         description: Export exceeds the configured row limit
 *       429:
 *         description: Rate limit exceeded
 */
router.get('/users/export', requireAdmin, userExportRateLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const adminId = (req as unknown as Record<string, unknown>).userId as string;
    const columns = parseUserExportColumns(req.query.columns);
    await logExportAudit(adminId, 'users', { columns });
    await streamRegisteredUsersExport(res, columns);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/export/users:
 *   get:
 *     summary: Stream users CSV export (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: CSV file stream
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *       401:
 *         description: Unauthorized
 */
router.get('/export/users', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const adminId = (req as unknown as Record<string, unknown>).userId as string;
    await logExportAudit(adminId, 'users');
    await streamUsersExport(res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/export/trades:
 *   get:
 *     summary: Stream trades CSV export (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *           format: date
 *     responses:
 *       200:
 *         description: CSV file stream
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *       401:
 *         description: Unauthorized
 */
router.get('/export/trades', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const adminId = (req as unknown as Record<string, unknown>).userId as string;
    const { from, to } = req.query as { from?: string; to?: string };
    await logExportAudit(adminId, 'trades', { from, to });
    await streamTradesExport(res, from, to);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/export/treasury:
 *   get:
 *     summary: Stream treasury CSV export (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: CSV file stream
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *       401:
 *         description: Unauthorized
 */
router.get('/export/treasury', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const adminId = (req as unknown as Record<string, unknown>).userId as string;
    await logExportAudit(adminId, 'treasury');
    await streamTreasuryExport(res);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/export/request:
 *   post:
 *     summary: Queue an async export and email it when ready (admin only)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type, email]
 *             properties:
 *               type:
 *                 type: string
 *                 enum: [trades]
 *               email:
 *                 type: string
 *                 format: email
 *               from:
 *                 type: string
 *                 format: date
 *               to:
 *                 type: string
 *                 format: date
 *     responses:
 *       202:
 *         description: Export queued
 *       400:
 *         description: Invalid request
 *       401:
 *         description: Unauthorized
 */
router.post('/export/request', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const adminId = (req as unknown as Record<string, unknown>).userId as string;
    const { type, from, to, email } = req.body as { type: string; from?: string; to?: string; email: string };

    if (!email || typeof email !== 'string') throw new AppError(400, 'email is required');
    if (type !== 'trades') throw new AppError(400, 'type must be "trades"');

    await logExportAudit(adminId, `async:${type}`, { from, to, email });

    // Respond immediately; build + send in background
    res.status(202).json({ message: 'Export queued. You will receive an email when ready.' });

    setImmediate(async () => {
      try {
        const csv = await buildTradesCsv(from, to);
        await sendExportReadyEmail(email, type, csv);
      } catch (err) {
        // Background failure — already responded 202, just log
        const { logger } = await import('../utils/logger');
        logger.error({ msg: 'Async export failed', err });
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /admin/oracle/refresh-whitelist:
 *   post:
 *     summary: Force-flush the oracle whitelist Redis cache (admin only)
 *     description: >
 *       Deletes the cached oracle whitelist from Redis so the next
 *       verification call re-reads ORACLE_WHITELIST env var and repopulates
 *       the cache. Use this immediately after removing a compromised oracle
 *       from the env config so all instances propagate the change within
 *       one TTL cycle.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Cache flushed successfully
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Redis error
 */
router.post('/oracle/refresh-whitelist', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const whitelist = (process.env.ORACLE_WHITELIST ?? '').split(',').map((value) => value.trim()).filter(Boolean);
    await flushOracleWhitelistCache();
    const adminId = ((req as unknown as Record<string, unknown>).userId as string | undefined) ?? null;
    await auditLog.write({
      adminId,
      action: 'oracle_whitelist_refresh',
      targetId: 'oracle_whitelist',
      beforeState: { addresses: whitelist },
      afterState: { addresses: whitelist },
    });
    res.json({ message: 'Oracle whitelist cache flushed. New whitelist will be loaded on next verification.' });
  } catch (err) {
    next(err);
  }
});

export default router;
