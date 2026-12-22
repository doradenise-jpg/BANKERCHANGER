'use client';

// ============================================================
// BANKERCHANGER — Fighter Profile Content
// Career record, upcoming markets and bet statistics for one fighter.
// Fighters have no ID of their own, so the route param is the fighter's
// name. All figures are derived from GET /api/markets?fighter=<name>.
// ============================================================

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { fetchMarkets } from '../../../services/api';
import { MarketStatusBadge } from '../../../components/market/MarketStatusBadge';
import { ScheduledTimeDisplay } from '../../../components/ui/ScheduledTimeDisplay';
import type { Market } from '../../../types';

// Backend MAX_LIMIT for GET /api/markets
const MARKET_FETCH_LIMIT = 200;

export interface FighterProfile {
  name: string;
  wins: number;
  losses: number;
  draws: number;
  noContests: number;
  /** Markets with status open or locked, soonest first */
  upcoming: Market[];
  /** Every market the fighter appears in, any status */
  marketsFought: number;
  /** XLM staked on this fighter's side across all of their markets */
  xlmBacked: number;
}

const normalise = (name: string): string => name.trim().toLowerCase();

/** Derives the profile for `fighterName` from a list of markets that may include other fighters. */
export function buildFighterProfile(fighterName: string, markets: Market[]): FighterProfile {
  const key = normalise(fighterName);
  const profile: FighterProfile = {
    name: fighterName,
    wins: 0,
    losses: 0,
    draws: 0,
    noContests: 0,
    upcoming: [],
    marketsFought: 0,
    xlmBacked: 0,
  };
  let stakeStroops = 0n;

  for (const market of markets) {
    // The API filter is a substring match, so confirm the exact name here.
    const side = normalise(market.fighter_a) === key ? 'a' : normalise(market.fighter_b) === key ? 'b' : null;
    if (side === null) continue;

    profile.name = side === 'a' ? market.fighter_a : market.fighter_b;
    profile.marketsFought += 1;
    stakeStroops += BigInt((side === 'a' ? market.pool_a : market.pool_b) || '0');

    if (market.status === 'open' || market.status === 'locked') {
      profile.upcoming.push(market);
    } else if (market.status === 'resolved') {
      if (market.outcome === 'draw') profile.draws += 1;
      else if (market.outcome === 'no_contest') profile.noContests += 1;
      else if (market.outcome === (side === 'a' ? 'fighter_a' : 'fighter_b')) profile.wins += 1;
      else if (market.outcome === (side === 'a' ? 'fighter_b' : 'fighter_a')) profile.losses += 1;
    }
  }

  profile.upcoming.sort((x, y) => new Date(x.scheduled_at).getTime() - new Date(y.scheduled_at).getTime());
  profile.xlmBacked = Number(stakeStroops) / 1e7;
  return profile;
}

function opponentOf(market: Market, fighterName: string): string {
  return normalise(market.fighter_a) === normalise(fighterName) ? market.fighter_b : market.fighter_a;
}

export function FighterProfileContent({ fighter_id }: { fighter_id: string }): JSX.Element {
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    setMarkets(null);
    setError(null);
    fetchMarkets({ fighter: fighter_id }, { limit: MARKET_FETCH_LIMIT })
      .then((response) => {
        if (cancelled) return;
        setMarkets(response.markets);
        setTotal(response.total);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e as Error);
      });
    return () => {
      cancelled = true;
    };
  }, [fighter_id]);

  if (error) {
    return (
      <main className="max-w-6xl mx-auto px-4 py-8 text-center">
        <p className="text-gray-400">Failed to load fighter. Please try again.</p>
      </main>
    );
  }

  if (markets === null) {
    return (
      <main className="max-w-6xl mx-auto px-4 py-8 text-center">
        <p className="text-gray-400">Loading fighter…</p>
      </main>
    );
  }

  const profile = buildFighterProfile(fighter_id, markets);

  if (profile.marketsFought === 0) {
    return (
      <main className="max-w-6xl mx-auto px-4 py-8 text-center">
        <p className="text-2xl font-bold text-white mb-2">Fighter not found</p>
        <p className="text-gray-400 mb-4">No markets found for “{fighter_id}”.</p>
        <Link href="/markets" className="text-amber-400 hover:underline text-sm">
          ← Back to Markets
        </Link>
      </main>
    );
  }

  const decided = profile.wins + profile.losses;
  const winRate = decided > 0 ? `${Math.round((profile.wins / decided) * 100)}%` : '—';
  const xlmBacked = profile.xlmBacked.toLocaleString(undefined, { maximumFractionDigits: 0 });

  return (
    <main className="max-w-6xl mx-auto px-4 py-6 space-y-8">
      {/* Header */}
      <div className="space-y-2">
        <h1 className="text-2xl font-bold text-white">{profile.name}</h1>
        <p className="text-sm text-gray-400">
          Record: {profile.wins}W – {profile.losses}L – {profile.draws}D
          {profile.noContests > 0 && ` – ${profile.noContests} NC`}
        </p>
      </div>

      {/* Career record and bet statistics */}
      <section aria-labelledby="fighter-stats-heading" className="space-y-3">
        <h2 id="fighter-stats-heading" className="text-lg font-semibold text-white">
          Career &amp; betting
        </h2>
        <dl className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: 'Wins', value: String(profile.wins) },
            { label: 'Losses', value: String(profile.losses) },
            { label: 'Win rate', value: winRate },
            { label: 'Markets fought', value: String(profile.marketsFought) },
            { label: 'XLM backed', value: xlmBacked },
          ].map((stat) => (
            <div key={stat.label} className="bg-gray-900 rounded-xl p-4 ring-1 ring-gray-800">
              <dt className="text-xs text-gray-500">{stat.label}</dt>
              <dd className="text-xl font-bold text-white mt-1">{stat.value}</dd>
            </div>
          ))}
        </dl>
        {total > markets.length && (
          <p className="text-xs text-gray-500">
            Statistics based on the {markets.length} most recent of {total} markets.
          </p>
        )}
      </section>

      {/* Upcoming markets */}
      <section aria-labelledby="fighter-upcoming-heading" className="space-y-3">
        <h2 id="fighter-upcoming-heading" className="text-lg font-semibold text-white">
          Upcoming markets
        </h2>
        {profile.upcoming.length === 0 ? (
          <p className="text-sm text-gray-400">No upcoming markets.</p>
        ) : (
          <ul className="space-y-3">
            {profile.upcoming.map((market) => (
              <li key={market.market_id}>
                <Link
                  href={`/markets/${market.market_id}`}
                  className="flex flex-wrap items-center justify-between gap-2 bg-gray-900 rounded-xl p-4 hover:bg-gray-800 transition-colors"
                >
                  <span className="font-bold text-white text-sm">
                    {profile.name} vs {opponentOf(market, profile.name)}
                  </span>
                  <div className="flex items-center gap-3 text-xs text-gray-400">
                    <MarketStatusBadge status={market.status} />
                    <ScheduledTimeDisplay scheduledAt={market.scheduled_at} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
