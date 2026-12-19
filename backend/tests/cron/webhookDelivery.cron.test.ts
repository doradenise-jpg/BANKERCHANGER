jest.mock('../../src/config/db', () => ({
  pool: {
    connect: jest.fn(),
    query: jest.fn(),
  },
}));

jest.mock('../../src/utils/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  },
}));

import { pool } from '../../src/config/db';
import { processDueWebhookDeliveries } from '../../src/cron/webhookDelivery.cron';

const webhookDelivery = {
  id: 'delivery-1',
  webhook_id: 'webhook-1',
  target_url: 'https://example.com/webhook',
  signing_secret: 'secret',
  event_type: 'market.created',
  payload: { market_id: 'market-1' },
  attempt_count: 0,
  retry_count: 0,
};

describe('webhook delivery retries', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = fetchMock;
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => '',
    });
  });

  function mockClaimedDelivery(retryCount: number): void {
    const client = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: webhookDelivery.id }] })
        .mockResolvedValueOnce({
          rows: [{ ...webhookDelivery, retry_count: retryCount }],
        })
        .mockResolvedValue({ rows: [] }),
      release: jest.fn(),
    };
    (pool.connect as jest.Mock).mockResolvedValue(client);
  }

  it.each([
    [0, 1_000],
    [1, 2_000],
    [2, 4_000],
    [3, 8_000],
  ])('schedules retry %i after %i milliseconds', async (retryCount, delayMs) => {
    mockClaimedDelivery(retryCount);

    await processDueWebhookDeliveries();

    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'retrying'"),
      [webhookDelivery.id, delayMs, 503, 'HTTP 503'],
    );
  });

  it('records a delivery in the dead-letter table after the fifth failed attempt', async () => {
    mockClaimedDelivery(4);

    await processDueWebhookDeliveries();

    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO webhook_delivery_dead_letters'),
      [webhookDelivery.id, 503, 'HTTP 503'],
    );
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      expect.any(Array),
    );
  });
});
