import { AppError } from '../../src/utils/AppError';
import type { Response } from 'express';

const mockPoolQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockConnect = jest.fn();

jest.mock('../../src/config/db', () => ({
  pool: {
    query: (...args: unknown[]) => mockPoolQuery(...args),
    connect: () => mockConnect(),
  },
}));
jest.mock('../../src/config/env', () => ({
  getEnv: () => ({ MAX_EXPORT_ROWS: 10 }),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn() },
}));

import {
  parseUserExportColumns,
  streamRegisteredUsersExport,
} from '../../src/services/export.service';

describe('parseUserExportColumns', () => {
  it('defaults to all supported columns in stable order', () => {
    expect(parseUserExportColumns(undefined)).toEqual([
      'email',
      'wallet',
      'created_at',
      'bet_count',
    ]);
  });

  it('preserves the requested order for a valid subset', () => {
    expect(parseUserExportColumns('bet_count, email')).toEqual(['bet_count', 'email']);
  });

  it('rejects unsupported columns and SQL expressions', () => {
    expect(() => parseUserExportColumns('email, password_hash')).toThrow(AppError);
    expect(() => parseUserExportColumns('email); DROP TABLE users; --')).toThrow(AppError);
  });

  it('rejects empty and duplicate selections', () => {
    expect(() => parseUserExportColumns('')).toThrow(AppError);
    expect(() => parseUserExportColumns('email,email')).toThrow(AppError);
  });

  it('rejects non-string query values', () => {
    expect(() => parseUserExportColumns(['email', 'wallet'])).toThrow(AppError);
  });
});

describe('streamRegisteredUsersExport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('streams just the requested columns and joins bet counts by wallet', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [{ count: '1' }] });
    const fetchResults = [
      {
        rows: [{
          email: 'user@example.com',
          wallet: 'GUSER',
          created_at: '2026-01-02T03:04:05.000Z',
          bet_count: '2',
        }],
      },
      { rows: [] },
    ];
    mockClientQuery.mockImplementation((query: string) => {
      if (query.startsWith('FETCH')) return Promise.resolve(fetchResults.shift());
      return Promise.resolve({ rows: [] });
    });
    const client = {
      query: mockClientQuery,
      release: jest.fn(),
    };
    mockConnect.mockResolvedValue(client);
    const response = {
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn().mockReturnValue(true),
      end: jest.fn(),
      writableEnded: false,
    } as unknown as Response;

    await streamRegisteredUsersExport(response, ['email', 'wallet', 'created_at', 'bet_count']);

    expect(response.write).toHaveBeenNthCalledWith(1, 'email,wallet,created_at,bet_count\n');
    expect(response.write).toHaveBeenNthCalledWith(
      2,
      'user@example.com,GUSER,2026-01-02T03:04:05.000Z,2\n',
    );
    expect(response.end).toHaveBeenCalled();
    expect(mockClientQuery.mock.calls[1][0]).toContain(
      'SELECT u.email AS email, u.stellar_address AS wallet',
    );
    expect(mockClientQuery.mock.calls[1][0]).toContain(
      'ON bet_counts.bettor_address = u.stellar_address',
    );
    expect(client.release).toHaveBeenCalled();
  });

  it('rejects an oversized export before opening a stream', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [{ count: '11' }] });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
    } as unknown as Response;

    await streamRegisteredUsersExport(response, ['email']);

    expect(response.status).toHaveBeenCalledWith(413);
    expect(response.json).toHaveBeenCalledWith({ error: 'Export too large' });
    expect(mockConnect).not.toHaveBeenCalled();
  });
});
