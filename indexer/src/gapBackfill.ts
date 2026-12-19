import type { Pool } from 'pg';
import type { rpc } from '@stellar/stellar-sdk';
import { acquireDistributedLock } from './distributedLock';
import { logger } from './logger';
import { indexerGapBackfillTotal } from './metrics';

/**
 * Background gap detection and backfill for the `blockchain_events` ledger
 * sequence.
 *
 * The poller advances a single cursor and assumes every ledger after it was
 * seen. After RPC downtime, restarts, or a skipped page that cursor can jump
 * forward and leave ledgers unprocessed. This task periodically scans
 * `blockchain_events` for holes in the ledger sequence and re-fetches the
 * missing ranges from RPC.
 *
 * Limitation: a ledger with no contract events never gets a row, so a hole
 * between two event-bearing ledgers may just be an empty ledger. Each hole is
 * therefore re-fetched once per process lifetime; empty holes cost one
 * `getEvents` call and yield nothing. The scan floor only advances past holes
 * that were successfully backfilled or exhausted their retries.
 */

export interface LedgerGap {
  fromLedger: number;
  toLedger: number;
}

export interface GapBackfillOptions {
  pool: Pool | null;
  contractId: string;
  fetchEventsPage: (request: Record<string, unknown>) => Promise<{ events: rpc.Api.EventResponse[] }>;
  processEvent: (event: rpc.Api.EventResponse) => void;
  scanIntervalMs?: number;
  lookbackLedgers?: number;
}

type ResolvedGapBackfillOptions = Omit<GapBackfillOptions, 'pool'> & { pool: Pool };

export const GAP_SCAN_INTERVAL_MS = Number(process.env.GAP_SCAN_INTERVAL_MS ?? 5 * 60 * 1000);
export const GAP_SCAN_LOOKBACK_LEDGERS = Number(process.env.GAP_SCAN_LOOKBACK_LEDGERS ?? 2000);
export const MAX_GAPS_PER_SCAN = 50;
export const MAX_GAP_ATTEMPTS = 3;
export const BACKFILL_PAGE_SIZE = 200;
const GAP_LOCK_KEY = 'indexer:gap_backfill:lock';
const GAP_LOCK_TTL_SECONDS = 300;

/**
 * Find holes in the ledger sequence of `blockchain_events` at or above
 * `fromLedger`. A hole is the run of ledgers strictly between two consecutive
 * distinct ledger sequences that both have stored events.
 */
export async function findBlockchainEventGaps(pool: Pool, fromLedger: number): Promise<LedgerGap[]> {
  const { rows } = await pool.query(
    `SELECT gap_start, gap_end
       FROM (
         SELECT ledger_sequence + 1 AS gap_start,
                LEAD(ledger_sequence) OVER (ORDER BY ledger_sequence) - 1 AS gap_end
           FROM (
             SELECT DISTINCT ledger_sequence
               FROM blockchain_events
              WHERE ledger_sequence >= $1
           ) AS ledgers
       ) AS gaps
      WHERE gap_end >= gap_start
      ORDER BY gap_start
      LIMIT $2`,
    [fromLedger, MAX_GAPS_PER_SCAN],
  );

  return rows.map((r) => ({
    fromLedger: Number(r.gap_start),
    toLedger: Number(r.gap_end),
  }));
}

/**
 * Re-fetch and process every event in `[fromLedger, toLedger]`. Event
 * processing is keyed on the same events the poller sees, so re-running a
 * range is safe. Returns the number of events handed to `processEvent`.
 */
export async function backfillLedgerGap(
  gap: LedgerGap,
  options: Pick<GapBackfillOptions, 'contractId' | 'fetchEventsPage' | 'processEvent'>,
): Promise<number> {
  const filters = [{ type: 'contract', contractIds: [options.contractId], topics: [['*']] }];
  let processed = 0;
  let cursor: string | undefined;

  for (;;) {
    const request: Record<string, unknown> = cursor
      ? { cursor, filters, limit: BACKFILL_PAGE_SIZE }
      : { startLedger: gap.fromLedger, filters, limit: BACKFILL_PAGE_SIZE };

    const page = await options.fetchEventsPage(request);
    if (page.events.length === 0) break;

    let passedGap = false;
    for (const event of page.events) {
      if (event.ledger > gap.toLedger) {
        passedGap = true;
        break;
      }
      options.processEvent(event);
      processed++;
    }

    if (passedGap || page.events.length < BACKFILL_PAGE_SIZE) break;

    const last = page.events[page.events.length - 1] as rpc.Api.EventResponse & { pagingToken?: string };
    if (!last.pagingToken) break;
    cursor = last.pagingToken;
  }

  return processed;
}

/**
 * Run one scan: detect holes above `scanFloor`, backfill them in order, and
 * return the new scan floor. Stops at the first gap that is still retrying so
 * that later gaps are not marked done ahead of it.
 */
export async function runGapBackfillCycle(
  options: ResolvedGapBackfillOptions,
  scanFloor: number,
  attempts: Map<number, number>,
): Promise<number> {
  const gaps = await findBlockchainEventGaps(options.pool, scanFloor + 1);
  let floor = scanFloor;

  for (const gap of gaps) {
    if (gap.fromLedger <= floor) continue;

    try {
      logger.info({ fromLedger: gap.fromLedger, toLedger: gap.toLedger }, 'Backfilling missing ledger range');
      const processed = await backfillLedgerGap(gap, options);
      indexerGapBackfillTotal.inc(gap.toLedger - gap.fromLedger + 1);
      logger.info({ fromLedger: gap.fromLedger, toLedger: gap.toLedger, processed }, 'Ledger range backfilled');
      attempts.delete(gap.fromLedger);
      floor = gap.toLedger;
    } catch (err) {
      const attempt = (attempts.get(gap.fromLedger) ?? 0) + 1;
      attempts.set(gap.fromLedger, attempt);
      const message = err instanceof Error ? err.message : String(err);

      if (attempt >= MAX_GAP_ATTEMPTS) {
        logger.error(
          { fromLedger: gap.fromLedger, toLedger: gap.toLedger, attempt, error: message },
          'Giving up on missing ledger range after repeated failures',
        );
        attempts.delete(gap.fromLedger);
        floor = gap.toLedger;
        continue;
      }

      logger.warn(
        { fromLedger: gap.fromLedger, toLedger: gap.toLedger, attempt, error: message },
        'Ledger range backfill failed, will retry',
      );
      break;
    }
  }

  return floor;
}

/**
 * Start the background gap backfill loop. Runs under a distributed lock so
 * that only one indexer replica scans at a time.
 */
export function startGapBackfillTask(options: GapBackfillOptions): void {
  if (!options.pool) {
    logger.warn('DATABASE_URL not configured; gap backfill task disabled');
    return;
  }

  const resolved: ResolvedGapBackfillOptions = { ...options, pool: options.pool };
  const intervalMs = options.scanIntervalMs ?? GAP_SCAN_INTERVAL_MS;
  const lookback = options.lookbackLedgers ?? GAP_SCAN_LOOKBACK_LEDGERS;
  const attempts = new Map<number, number>();
  let scanFloor: number | null = null;

  const tick = async (): Promise<void> => {
    let lock: Awaited<ReturnType<typeof acquireDistributedLock>> = null;
    try {
      lock = await acquireDistributedLock({ key: GAP_LOCK_KEY, ttl: GAP_LOCK_TTL_SECONDS });
      if (lock) {
        if (scanFloor === null) {
          const { rows } = await resolved.pool.query('SELECT MAX(ledger_sequence) AS max FROM blockchain_events');
          const max = Number(rows[0]?.max ?? 0);
          scanFloor = Math.max(0, max - lookback);
        }
        scanFloor = await runGapBackfillCycle(resolved, scanFloor, attempts);
      }
    } catch (err) {
      logger.error({ error: err instanceof Error ? err.message : String(err) }, 'Gap backfill cycle failed');
    } finally {
      if (lock) await lock.release();
      const timer = setTimeout(tick, intervalMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
  };

  void tick();
}
