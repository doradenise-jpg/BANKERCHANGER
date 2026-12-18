import { defaultDbAdapter } from '../../src/services/MarketService';
import { pool } from '../../src/config/db';

jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/services/cache.service', () => ({
  cacheDelete: jest.fn(),
  cacheDeletePattern: jest.fn(),
  get: jest.fn(),
  set: jest.fn(),
}));
jest.mock('../../src/services/StellarService', () => ({}));

describe('market soft-delete filtering', () => {
  it('excludes deleted markets from unfiltered database lists', async () => {
    jest.mocked(pool.query).mockResolvedValueOnce({ rows: [] } as never);

    await defaultDbAdapter.findMarkets();

    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('m.deleted_at IS NULL'),
      [],
    );
  });
});
