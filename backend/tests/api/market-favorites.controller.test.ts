import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import {
  favoriteMarket,
  getMarket,
  unfavoriteMarket,
} from '../../src/api/controllers/MarketController';

jest.mock('../../src/services/MarketService');
import * as MarketService from '../../src/services/MarketService';

const market = { market_id: 'market-1', status: 'open' };

function createRequest(userId?: string): Request {
  return {
    params: { market_id: 'market-1' },
    userId,
  } as unknown as Request;
}

function createResponse(): {
  res: Response;
  status: jest.Mock;
  json: jest.Mock;
} {
  const json = jest.fn();
  const status = jest.fn().mockReturnThis();
  return {
    res: { status, json } as unknown as Response,
    status,
    json,
  };
}

const next = jest.fn() as jest.MockedFunction<NextFunction>;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('market favorite controller', () => {
  it('marks public market detail as not favorited for anonymous users', async () => {
    (MarketService.getMarketById as jest.Mock).mockResolvedValue(market);
    const { res, status, json } = createResponse();

    await getMarket(createRequest(), res, next);

    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ ...market, is_favorited: false });
    expect(MarketService.isMarketFavorited).not.toHaveBeenCalled();
  });

  it('includes the authenticated user favorite state in market detail', async () => {
    (MarketService.getMarketById as jest.Mock).mockResolvedValue(market);
    (MarketService.isMarketFavorited as jest.Mock).mockResolvedValue(true);
    const { res, json } = createResponse();

    await getMarket(createRequest('user-1'), res, next);

    expect(json).toHaveBeenCalledWith({ ...market, is_favorited: true });
    expect(MarketService.isMarketFavorited).toHaveBeenCalledWith('user-1', 'market-1');
  });

  it('favorites a market for the authenticated user', async () => {
    const { res, status, json } = createResponse();

    await favoriteMarket(createRequest('user-1'), res, next);

    expect(MarketService.favoriteMarket).toHaveBeenCalledWith('user-1', 'market-1');
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ market_id: 'market-1', is_favorited: true });
  });

  it('unfavorites a market for the authenticated user', async () => {
    const { res, status, json } = createResponse();

    await unfavoriteMarket(createRequest('user-1'), res, next);

    expect(MarketService.unfavoriteMarket).toHaveBeenCalledWith('user-1', 'market-1');
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ market_id: 'market-1', is_favorited: false });
  });
});
