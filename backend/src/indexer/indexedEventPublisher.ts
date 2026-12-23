import { redis } from '../config/redis';
import { logger } from '../utils/logger';
import type { RawStellarEvent } from './StellarIndexer';

export const INDEXED_EVENTS_CHANNEL = 'indexed_events';
export const INDEXED_EVENTS_STREAM = 'indexed_events:stream';

export function publishIndexedEvent(event: RawStellarEvent): void {
  const serializedEvent = JSON.stringify(event);

  void redis.publish(INDEXED_EVENTS_CHANNEL, serializedEvent).catch((err) => {
    logger.warn(
      { err, tx_hash: event.tx_hash },
      'Failed to publish indexed event to Redis Pub/Sub'
    );
  });

  void redis.xadd(INDEXED_EVENTS_STREAM, '*', 'event', serializedEvent).catch((err) => {
    logger.warn({ err, tx_hash: event.tx_hash }, 'Failed to append indexed event to Redis Stream');
  });
}
