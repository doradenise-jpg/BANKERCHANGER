import { pool } from '../config/db';
import { cacheDeletePattern, invalidateTag, CACHE_TAGS } from '../services/cache.service';

export interface RawStellarEvent {
  contract_address: string;
  event_type: string;
  topics: string[];
  data: string;
  ledger_sequence: number;
  ledger_close_time: string;
  tx_hash: string;
}

export interface EventProcessor {
  process(event: RawStellarEvent): Promise<void>;
}

function parsePayload(data: string): Record<string, unknown> {
  try {
    return JSON.parse(data);
  } catch {
    return {};
  }
}

export class StellarEventProcessor implements EventProcessor {
  async process(event: RawStellarEvent): Promise<void> {
    try {
      const eventType = event.event_type;

      if (eventType === 'market_created') {
        await this.handleMarketCreated(event);
      } else if (eventType === 'bet_placed') {
        await this.handleBetPlaced(event);
      } else if (eventType === 'market_locked') {
        await this.handleMarketLocked(event);
      } else if (eventType === 'market_resolved') {
        await this.handleMarketResolved(event);
      } else if (eventType === 'market_cancelled') {
        await this.handleMarketCancelled(event);
      } else if (eventType === 'winnings_claimed') {
        await this.handleWinningsClaimed(event);
      } else if (eventType === 'refund_claimed') {
        await this.handleRefundClaimed(event);
      } else if (eventType === 'fees_withdrawn') {
        await this.handleFeesWithdrawn(event);
      } else {
        // Log unknown event types to prevent silent data loss
        console.warn(
          `[Indexer] Unknown event type "${eventType}" on contract ${event.contract_address} ` +
          `(tx: ${event.tx_hash}, ledger: ${event.ledger_sequence}). ` +
          `Full event payload: ${JSON.stringify(event)}`,
        );
      }
    } catch (err) {
      console.error(`Error processing event ${event.tx_hash}:`, err);
    }
  }

  private async handleMarketCreated(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);

    try {
      const marketData = {
        market_id: p.market_id ?? event.topics[1],
        contract_address: event.contract_address,
        match_id: p.match_id ?? '',
        fighter_a: p.fighter_a ?? '',
        fighter_b: p.fighter_b ?? '',
        weight_class: p.weight_class ?? '',
        title_fight: p.title_fight ?? false,
        venue: p.venue ?? '',
        scheduled_at: p.scheduled_at ?? event.ledger_close_time ?? new Date(),
        fee_bps: p.fee_bps ?? 200,
        lock_before_secs: p.lock_before_secs ?? 3600,
        status: 'open',
        ledger_sequence: event.ledger_sequence,
      };

      await pool.query(
        `INSERT INTO markets
           (market_id, contract_address, match_id, fighter_a, fighter_b,
            weight_class, title_fight, venue, scheduled_at, fee_bps, lock_before_secs, status, ledger_sequence)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (market_id) DO NOTHING`,
        [
          marketData.market_id,
          marketData.contract_address,
          marketData.match_id,
          marketData.fighter_a,
          marketData.fighter_b,
          marketData.weight_class,
          marketData.title_fight,
          marketData.venue,
          marketData.scheduled_at,
          marketData.fee_bps,
          marketData.lock_before_secs,
          marketData.status,
          marketData.ledger_sequence,
        ]
      );

      await invalidateTag(CACHE_TAGS.marketLists);
      console.log(`[Indexer] Market created: ${marketData.market_id}`);
    } catch (err) {
      console.error(`[Indexer] Error handling MarketCreated event:`, err);
      throw err;
    }
  }

  private async handleBetPlaced(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const insertedBet = await client.query(
        `INSERT INTO bets
           (market_id, bettor_address, side, amount, amount_xlm, placed_at, tx_hash, ledger_sequence)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (tx_hash) DO NOTHING
        RETURNING tx_hash`,
        [
          p.market_id ?? event.topics[1],
          p.bettor_address ?? event.topics[2],
          p.side ?? p.outcome ?? event.topics[3],
          p.amount,
          Number(p.amount) / 10_000_000,
          p.placed_at ?? event.ledger_close_time ?? new Date(),
          event.tx_hash,
          event.ledger_sequence,
        ]
      );
      if (insertedBet.rows.length > 0) {
        const side = p.side ?? p.outcome ?? event.topics[3];
        const col =
          side === 'fighter_a' ? 'pool_a' : side === 'fighter_b' ? 'pool_b' : 'pool_draw';
        await client.query(
          `UPDATE markets
            SET ${col}      = ${col} + $1,
                total_pool  = total_pool + $1,
                updated_at  = NOW()
          WHERE market_id   = $2`,
          [p.amount, p.market_id ?? event.topics[1]]
        );
      }
      await client.query('COMMIT');
      await invalidateTag(CACHE_TAGS.marketLists);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const { engagementService } = await import('../services/engagement.service');
    await engagementService.recordBetPlaced(
      p.bettor_address ?? event.topics[2],
      event.tx_hash
    );
  }

  private async handleMarketLocked(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);
    await pool.query(`UPDATE markets SET status = 'locked', updated_at = NOW() WHERE market_id = $1`, [
      p.market_id ?? event.topics[1],
    ]);
    await invalidateTag(CACHE_TAGS.marketLists);
  }

  private async handleMarketResolved(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);
    const marketId = (p.market_id as string | undefined) ?? event.topics[1];
    const outcome = (p.winning_outcome ?? p.outcome ?? event.topics[2]) as string | undefined;
    const oracleAddress = (p.oracle_address ?? event.topics[3]) as string | undefined;
    const resolvedAt = (p.resolved_at ?? event.ledger_close_time) as string;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `UPDATE markets
          SET status = 'resolved', outcome = $1, resolved_at = $2, oracle_used = $3, updated_at = NOW()
        WHERE market_id = $4`,
        [outcome, resolvedAt, oracleAddress ?? null, marketId]
      );

      await enqueueWebhookEvent(
        client,
        'market.resolved',
        event.tx_hash || `${marketId}:${resolvedAt}`,
        {
          id: event.tx_hash,
          type: 'market.resolved',
          created_at: resolvedAt,
          data: { ...p, market_id: marketId, winning_outcome: outcome, oracle_address: oracleAddress },
        },
      );

      await client.query(
        `INSERT INTO oracle_reports
           (match_id, oracle_address, outcome, reported_at, signature, accepted, tx_hash)
         VALUES ($1, $2, $3, $4, $5, TRUE, $6)
         ON CONFLICT DO NOTHING`,
        [p.match_id ?? '', oracleAddress ?? '', outcome ?? '', resolvedAt, p.signature ?? '', event.tx_hash]
      );

      const { rows: bettors } = await client.query(`SELECT DISTINCT bettor_address FROM bets WHERE market_id = $1`, [
        marketId,
      ]);

      for (const bettor of bettors) {
        await client.query(
          `INSERT INTO notification_jobs (bettor_address, market_id, job_type, status, created_at)
           VALUES ($1, $2, $3, $4, NOW())`,
          [bettor.bettor_address, marketId, 'market_resolved', 'pending']
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // Gamification: credit prediction streaks to winning bettors and broadcast
    // real-time leaderboard rank updates.
    await this.creditEngagementStreaks(marketId, outcome);

    await cacheDeletePattern(`market:${marketId}*`);
    await invalidateTag(CACHE_TAGS.marketLists);
  }

  /**
   * After a market resolves, update the engagement streak for every bettor who
   * backed the winning side and emit leaderboard rank updates over WebSocket.
   */
  private async creditEngagementStreaks(marketId: string, outcome: string | undefined): Promise<void> {
    if (!outcome) return;
    try {
      const { rows: winners } = await pool.query(
        `SELECT bettor_address FROM bets WHERE market_id = $1 AND side = $2`,
        [marketId, outcome]
      );
      const { engagementService } = await import('../services/engagement.service');
      for (const winner of winners) {
        await engagementService.recordPredictionResult(winner.bettor_address, true);
      }
    } catch (err) {
      console.error(`[Indexer] Error crediting engagement streaks for market ${marketId}:`, err);
    }
  }

  private async handleMarketCancelled(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);
    const marketId = (p.market_id as string | undefined) ?? event.topics[1];
    const cancelledBy = (p.cancelled_by ?? event.topics[2]) as string | undefined;
    const reason = (p.reason ?? event.topics[3]) as string | undefined;
    const cancelledAt = (p.cancelled_at ?? event.ledger_close_time) as string;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `UPDATE markets
          SET status = 'cancelled', cancelled_at = $1, cancelled_by = $2, cancel_reason = $3, updated_at = NOW()
        WHERE market_id = $4`,
        [cancelledAt, cancelledBy ?? null, reason ?? null, marketId]
      );

      await enqueueWebhookEvent(
        client,
        'market.cancelled',
        event.tx_hash || `${marketId}:${cancelledAt}`,
        {
          id: event.tx_hash,
          type: 'market.cancelled',
          created_at: cancelledAt,
          data: { ...p, market_id: marketId, cancelled_by: cancelledBy, reason },
        },
      );

      const { rows: bettors } = await client.query(`SELECT DISTINCT bettor_address FROM bets WHERE market_id = $1`, [
        marketId,
      ]);

      for (const bettor of bettors) {
        await client.query(
          `INSERT INTO notification_jobs (bettor_address, market_id, job_type, status, created_at)
           VALUES ($1, $2, $3, $4, NOW())`,
          [bettor.bettor_address, marketId, 'market_cancelled', 'pending']
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await cacheDeletePattern(`market:${marketId}*`);
    await invalidateTag(CACHE_TAGS.marketLists);
  }

  private async handleWinningsClaimed(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);
    await pool.query(
      `UPDATE bets
        SET claimed = TRUE, claimed_at = NOW(), payout = $1
      WHERE market_id = $2 AND bettor_address = $3`,
      [p.payout ?? null, p.market_id, p.bettor_address]
    );
  }

  private async handleRefundClaimed(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);
    await pool.query(
      `UPDATE bets
        SET claimed = TRUE, claimed_at = NOW(), payout = $1
      WHERE market_id = $2 AND bettor_address = $3`,
      [p.refund_amount ?? null, p.market_id ?? event.topics[1], p.bettor_address ?? event.topics[2]]
    );
  }

  /**
   * Records a fee withdrawal emitted by `withdraw_fees` so the indexer keeps an
   * audit trail of protocol fees without reading contract storage.
   */
  private async handleFeesWithdrawn(event: RawStellarEvent): Promise<void> {
    const p = parsePayload(event.data);
    const recipient = (p.recipient ?? p.admin_address ?? event.topics[1]) as string | undefined;
    const amount = p.amount ?? p.fee_amount ?? null;
    const marketId = (p.market_id ?? event.topics[2] ?? null) as string | null;
    const withdrawnAt = (p.withdrawn_at ?? event.ledger_close_time) as string;

    await pool.query(
      `INSERT INTO fee_withdrawals
         (recipient_address, market_id, amount, amount_xlm, withdrawn_at, tx_hash, ledger_sequence)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tx_hash) DO NOTHING`,
      [
        recipient ?? '',
        marketId,
        amount,
        amount != null ? Number(amount) / 10_000_000 : null,
        withdrawnAt,
        event.tx_hash,
        event.ledger_sequence,
      ]
    );

    await invalidateTag(CACHE_TAGS.marketLists);
    console.log(`[Indexer] Fees withdrawn: ${amount} to ${recipient}`);
  }
}
