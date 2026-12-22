import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn() },
}));

import { pool } from '../../src/config/db';
import {
  favoriteMarket,
  isMarketFavorited,
  unfavoriteMarket,
} from '../../src/services/MarketService';

const query = pool.query as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('market favorite persistence', () => {
  it('returns the favorite state from the database', async () => {
    query.mockResolvedValue({ rows: [{ is_favorited: true }] });

    await expect(isMarketFavorited('user-1', 'market-1')).resolves.toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('user_market_favorites'), [
      'user-1',
      'market-1',
    ]);
  });

  it('inserts a favorite and treats an existing favorite as success', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });

    await expect(favoriteMarket('user-1', 'market-1')).resolves.toBeUndefined();
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('ON CONFLICT (user_id, market_id) DO NOTHING'),
      ['user-1', 'market-1'],
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      'SELECT 1 FROM markets WHERE market_id = $1',
      ['market-1'],
    );
  });

  it('rejects a favorite request for a missing market', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });

    await expect(favoriteMarket('user-1', 'missing-market')).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('makes removing a nonexistent favorite idempotent for an existing market', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });

    await expect(unfavoriteMarket('user-1', 'market-1')).resolves.toBeUndefined();
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('DELETE FROM user_market_favorites'),
      ['user-1', 'market-1'],
    );
  });
});
