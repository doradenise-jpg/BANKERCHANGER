import { describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';
import app from '../server';
import { updateLastLedger } from '../health';
import * as poller from '../poller';

jest.mock('../poller', () => ({
  getPollerHealth: jest.fn(() => ({
    isRunning: false,
    consecutiveFailures: 0,
    lastError: null,
    lastErrorAt: null,
    lastSuccessfulPollAt: null,
    eventsProcessed: 0,
  })),
}));

describe('GET /health', () => {
  it('should report unhealthy until a ledger has been indexed', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      success: false,
      status: 'unhealthy',
      lastLedger: null,
      cursorAge: null,
    });
  });

  it('should report healthy after the poller indexes a ledger', async () => {
    jest.spyOn(poller, 'getPollerHealth').mockReturnValue({
      isRunning: true,
      consecutiveFailures: 0,
      lastError: null,
      lastErrorAt: null,
      lastSuccessfulPollAt: null,
      eventsProcessed: 1,
    });
    updateLastLedger(12345);

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      status: 'healthy',
      lastLedger: 12345,
    });
    expect(response.body.cursorAge).toBeGreaterThanOrEqual(0);
  });
});
