import app, { gracefulShutdown } from './server';
import { pollEvents } from './poller';
import { initWebSocketServer } from './ws';
import { logger } from './logger';

const PORT = process.env.PORT || 3002;

const httpServer = app.listen(PORT, () => {
  logger.info({ port: PORT }, 'Indexer REST API running');
  // Start polling Horizon in the background
  pollEvents();
});

initWebSocketServer(httpServer);
logger.info({ port: PORT, path: '/ws' }, 'Indexer WebSocket stream available');

// Drain in-flight requests for up to 10s on SIGTERM (Docker stop) before exiting.
const shutdown = (signal: string) => {
  logger.info({ signal }, 'shutdown signal received; draining');
  gracefulShutdown(httpServer, 10000)
    .catch((err) => logger.error({ err }, 'graceful shutdown failed'))
    .finally(() => process.exit(0));
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));