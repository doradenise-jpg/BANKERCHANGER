import express from 'express';
import request from 'supertest';
import usersRouter from '../../src/routes/users.routes';
import { pool } from '../../src/config/db';

jest.mock('../../src/config/db', () => ({ pool: { connect: jest.fn(), query: jest.fn() } }));
jest.mock('../../src/api/controllers/UsersController.js', () => ({
  usersController: {
    getMyProfile: jest.fn(),
    updateMyProfile: jest.fn(),
    listUsers: jest.fn(),
    suspendUser: jest.fn(),
    updateRole: jest.fn(),
    exportHistory: jest.fn(),
    getProfile: jest.fn(),
  },
}));
jest.mock('../../src/repositories/user.repository.js', () => ({
  UserRepository: jest.fn().mockImplementation(() => ({ findById: jest.fn() })),
}));
jest.mock('../../src/middleware/auth.middleware', () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as unknown as Record<string, unknown>).userId = 'user-1';
    next();
  },
}));
jest.mock('../../src/middleware/admin.middleware.js', () => ({
  requireAdmin: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

describe('DELETE /api/users/me', () => {
  const client = {
    query: jest.fn(),
    release: jest.fn(),
  };
  const app = express();

  beforeAll(() => {
    app.use('/api/users', usersRouter);
    app.use((err: Error & { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.statusCode ?? 500).json({ message: err.message });
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (pool.connect as jest.Mock).mockResolvedValue(client);
    client.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] })
      .mockResolvedValueOnce({ rows: [{ deleted_at: new Date('2026-12-22T12:00:00Z') }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
  });

  it('soft-deletes the account and writes its audit record in the same transaction', async () => {
    const response = await request(app).delete('/api/users/me');

    expect(response.status).toBe(200);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE users'),
      ['user-1'],
    );
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO admin_audit_log'),
      [
        null,
        'user_delete',
        'user-1',
        { deleted_at: null },
        { deleted_at: new Date('2026-12-22T12:00:00Z') },
      ],
    );
    expect(client.query).toHaveBeenCalledWith('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });

  it('does not log a deletion when the user does not exist', async () => {
    client.query.mockReset().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });

    const response = await request(app).delete('/api/users/me');

    expect(response.status).toBe(404);
    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO admin_audit_log'),
      expect.anything(),
    );
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
  });
});
