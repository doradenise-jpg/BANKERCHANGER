import request from 'supertest';
import app from '../server';
import { updateLastLedger } from '../health';
import * as poller from '../poller';

describe('GET /health', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should report starting and return 503 before any ledger is processed', async () => {
    jest.spyOn(poller, 'getPollerHealth').mockReturnValue({
      isRunning: true,
      consecutiveFailures: 0,
      lastError: null,
      lastErrorAt: null,
      lastSuccessfulPollAt: null,
      eventsProcessed: 0,
    });

    const response = await request(app).get('/health');

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      success: false,
      status: 'starting',
      lastLedger: null,
      cursorAge: null,
    });
  });

  it('should return healthy after a ledger is processed while the poller is running', async () => {
    jest.spyOn(poller, 'getPollerHealth').mockReturnValue({
      isRunning: true,
      consecutiveFailures: 0,
      lastError: null,
      lastErrorAt: null,
      lastSuccessfulPollAt: new Date().toISOString(),
      eventsProcessed: 1,
    });
    updateLastLedger(12345);

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('healthy');
    expect(response.body.success).toBe(true);
    expect(response.body.lastLedger).toBe(12345);
    expect(response.body.cursorAge).toBeGreaterThanOrEqual(0);
  });

  it('should remain unhealthy when the poller is stopped', async () => {
    jest.spyOn(poller, 'getPollerHealth').mockReturnValue({
      isRunning: false,
      consecutiveFailures: 0,
      lastError: null,
      lastErrorAt: null,
      lastSuccessfulPollAt: null,
      eventsProcessed: 0,
    });
    updateLastLedger(12346);

    const response = await request(app).get('/health');

    expect(response.status).toBe(503);
    expect(response.body.status).toBe('unhealthy');
  });
});
