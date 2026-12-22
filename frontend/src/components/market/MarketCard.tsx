// ============================================================
// BANKERCHANGER — MarketCard Component
// Compact card for the home page market grid.
// Contributors: implement the JSX body.
// ============================================================

import Link from 'next/link';
import type { Market } from '../../types';
import { MarketOddsBar } from './MarketOddsBar';
import { MarketStatusBadge } from './MarketStatusBadge';
import { CountdownTimer } from '../ui/CountdownTimer';
import { ScheduledTimeDisplay } from '../ui/ScheduledTimeDisplay';

interface MarketCardProps {
  market: Market;
  isNew?: boolean;
}

export function MarketCard({ market, isNew = false }: MarketCardProps): JSX.Element {
  const totalXlm = Math.floor(parseInt(market.total_pool, 10) / 1e7).toLocaleString();
  const betCount = (market as any).bet_count ? Number((market as any).bet_count).toLocaleString() : '0';

  return (
    <div className="relative block bg-gray-900 rounded-xl p-4 hover:bg-gray-800 transition-colors space-y-3">
      {/* Whole-card link. Sits under the fighter links (relative z-10), which cannot be nested inside an <a>. */}
      <Link
        href={`/markets/${market.market_id}`}
        className="absolute inset-0 rounded-xl"
        aria-label={`${market.fighter_a} vs ${market.fighter_b}`}
      />

      {/* Fighters */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <Link
          href={`/fighters/${encodeURIComponent(market.fighter_a)}`}
          className="relative z-10 font-bold text-white text-sm truncate hover:underline"
        >
          {market.fighter_a}
        </Link>
        <span className="text-gray-500 text-xs shrink-0">vs</span>
        <Link
          href={`/fighters/${encodeURIComponent(market.fighter_b)}`}
          className="relative z-10 font-bold text-white text-sm truncate text-right hover:underline"
        >
          {market.fighter_b}
        </Link>
      </div>

      {/* Badges */}
      <div className="flex flex-wrap items-center gap-2">
        <MarketStatusBadge status={market.status} />
        {isNew && (
          <span className="text-xs text-green-300 bg-green-400/10 px-2 py-0.5 rounded-full">
            New!
          </span>
        )}
        <span className="text-xs text-gray-400 bg-gray-800 px-2 py-0.5 rounded-full">{market.weight_class}</span>
        {market.title_fight && (
          <span className="text-xs text-amber-400 bg-amber-400/10 px-2 py-0.5 rounded-full">🏆 Title Fight</span>
        )}
        {(BigInt(market.total_pool || '0') === 0n || parseInt(market.total_pool, 10) === 0) && (
          <span className="text-xs text-amber-300 bg-amber-400/10 px-2 py-0.5 rounded-full" data-testid="no-bets-badge">
            No bets yet
          </span>
        )}
      </div>

      {/* Odds bar */}
      <MarketOddsBar
        pool_a={market.pool_a}
        pool_b={market.pool_b}
        pool_draw={market.pool_draw}
        fighter_a={market.fighter_a}
        fighter_b={market.fighter_b}
      />

      {/* Footer */}
      <div className="flex items-center justify-between text-xs text-gray-400 gap-2">
        <div className="flex flex-col gap-1">
          <ScheduledTimeDisplay scheduledAt={market.scheduled_at} />
          <CountdownTimer targetDate={market.scheduled_at} label="Starts in" />
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="text-right">{totalXlm} XLM pooled</span>
          <span className="text-right">🥊 {betCount} bets</span>
        </div>
      </div>
    </div>
  );
}
