import express from 'express';
import request from './openapi-test-request';

describe('OpenAPI response validation', () => {
  it('accepts a body matching the documented response schema', async () => {
    const app = express();
    app.get('/health', (_req, res) => {
      res.json({ status: 'ok', db: 'connected', redis: 'connected', version: '1.0.0' });
    });

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
  });

  it('validates plain-text response bodies', async () => {
    const app = express();
    app.get('/metrics', (_req, res) => {
      res.type('text/plain').send('requests_total 1');
    });

    const response = await request(app).get('/metrics');

    expect(response.status).toBe(200);
  });

  it('rejects a body that drifts from the documented response schema', async () => {
    const app = express();
    app.get('/health', (_req, res) => {
      res.json({ status: 200 });
    });

    await expect(request(app).get('/health')).rejects.toThrow(
      'OpenAPI response schema mismatch for GET /health (200)'
    );
  });

  it('resolves component references and versioned API paths', async () => {
    const app = express();
    app.get('/api/v2/markets/:id', (_req, res) => {
      res.json({ id: 'not-an-integer' });
    });

    await expect(request(app).get('/api/v2/markets/market-1')).rejects.toThrow(
      'OpenAPI response schema mismatch for GET /api/v2/markets/market-1 (200)'
    );
  });
});
