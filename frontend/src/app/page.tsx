// ============================================================
// BANKERCHANGER — Home Page (/)
// Lists all boxing markets with filters, sorting, and pagination.
// Users can opt in to infinite scroll (persisted in localStorage).
// ============================================================

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMarkets } from '../hooks/useMarkets';
import { useInfiniteMarkets } from '../hooks/queries/useMarkets';
import { MarketCard } from '../components/market/MarketCard';
import { MarketCardSkeleton } from '../components/market/MarketCardSkeleton';
import { StatsBanner } from '../components/ui/StatsBanner';
import { MarketFilters } from '../components/market/MarketFilters';
import type { MarketFilters as MarketFilterParams } from '../services/api';
import type { Market } from '../types';

const LIMIT = 12;
const LIST_MODE_KEY = 'bankerchanger_market_list_mode';

type ListMode = 'pages' | 'infinite';

export default function HomePage(): JSX.Element {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [listMode, setListMode] = useState<ListMode>('pages');

  // Read the opt-in setting after mount to avoid a hydration mismatch
  useEffect(() => {
    if (localStorage.getItem(LIST_MODE_KEY) === 'infinite') setListMode('infinite');
  }, []);

  const toggleListMode = useCallback(() => {
    const next: ListMode = listMode === 'infinite' ? 'pages' : 'infinite';
    localStorage.setItem(LIST_MODE_KEY, next);
    setListMode(next);
  }, [listMode]);

  const weightClass = searchParams.get('weight_class') ?? 'All Weight Classes';
  const status      = searchParams.get('status')       ?? 'All';
  const sort        = searchParams.get('sort')         ?? 'date_desc';
  const search      = searchParams.get('search')       ?? '';
  const page        = Number(searchParams.get('page') ?? '1');

  const filters = useMemo<MarketFilterParams>(
    () => ({
      weight_class: weightClass === 'All Weight Classes' ? undefined : weightClass,
      status: status === 'All' ? undefined : status.toLowerCase(),
      sort: sort as 'date_asc' | 'date_desc' | 'pool_desc',
      search: search || undefined,
    }),
    [weightClass, status, sort, search],
  );

  // Only pagination writes params from this component now; MarketFilters
  // owns filter params and writes them directly.
  const setPage = useCallback(
    (next: number) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set('page', String(next));
      router.replace(`?${params.toString()}`);
    },
    [router, searchParams],
  );

  return (
    <main className="max-w-6xl mx-auto px-4 py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-black text-white">BANKERCHANGER</h1>
        <p className="text-gray-400 text-sm mt-1">Decentralized boxing prediction markets on Stellar</p>
      </div>

      <StatsBanner />

      {/* MarketFilters reads and writes URL params directly — no prop wiring needed. */}
      <MarketFilters />

      <div className="flex justify-end">
        <button
          type="button"
          onClick={toggleListMode}
          aria-pressed={listMode === 'infinite'}
          className="px-3 py-1.5 text-xs rounded-lg bg-gray-800 text-gray-300 hover:bg-gray-700"
        >
          Infinite scroll: {listMode === 'infinite' ? 'On' : 'Off'}
        </button>
      </div>

      {listMode === 'infinite' ? (
        <InfiniteMarketList filters={filters} />
      ) : (
        <PagedMarketList filters={filters} page={page} setPage={setPage} />
      )}
    </main>
  );
}

interface PagedMarketListProps {
  filters: MarketFilterParams;
  page: number;
  setPage: (next: number) => void;
}

function PagedMarketList({ filters, page, setPage }: Readonly<PagedMarketListProps>): JSX.Element {
  const { markets, newMarketIds, total, isLoading, error } = useMarkets(filters, { page, limit: LIMIT });

  const totalPages = Math.ceil(total / LIMIT);
  const showSkeleton = isLoading && markets.length === 0;

  return (
    <>
      {error && (
        <p className="text-red-400 text-sm bg-red-900/20 rounded-lg px-4 py-2">
          Failed to load markets: {error.message}
        </p>
      )}

      {showSkeleton ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <MarketCardSkeleton key={i} />
          ))}
        </div>
      ) : markets.length === 0 ? (
        <p className="text-gray-500 text-center py-16">
          No markets found. Try changing your filters.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {markets.map((m) => (
            <MarketCard key={m.market_id} market={m} isNew={newMarketIds.has(m.market_id)} />
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-4 pt-2">
          <button
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
            className="px-4 py-2 text-sm rounded-lg bg-gray-800 text-white disabled:opacity-40 hover:bg-gray-700 disabled:cursor-not-allowed"
          >
            ← Prev
          </button>
          <span className="text-gray-400 text-sm">
            {page} / {totalPages}
          </span>
          <button
            disabled={page >= totalPages}
            onClick={() => setPage(page + 1)}
            className="px-4 py-2 text-sm rounded-lg bg-gray-800 text-white disabled:opacity-40 hover:bg-gray-700 disabled:cursor-not-allowed"
          >
            Next →
          </button>
        </div>
      )}
    </>
  );
}

interface InfiniteMarketListProps {
  filters: MarketFilterParams;
}

function InfiniteMarketList({ filters }: Readonly<InfiniteMarketListProps>): JSX.Element {
  const { data, error, isLoading, isFetchingNextPage, hasNextPage, fetchNextPage } =
    useInfiniteMarkets(filters, LIMIT);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Fetch the next page when the sentinel below the grid scrolls into view
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasNextPage || isFetchingNextPage || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Offset pagination can repeat a market when new ones are created mid-scroll
  const markets = useMemo<Market[]>(() => {
    const seen = new Set<string>();
    const unique: Market[] = [];
    for (const m of data?.pages.flatMap((p) => p.markets) ?? []) {
      if (seen.has(m.market_id)) continue;
      seen.add(m.market_id);
      unique.push(m);
    }
    return unique;
  }, [data]);
  const showSkeleton = isLoading && markets.length === 0;

  return (
    <>
      {error && (
        <p className="text-red-400 text-sm bg-red-900/20 rounded-lg px-4 py-2">
          Failed to load markets: {error.message}
        </p>
      )}

      {showSkeleton ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <MarketCardSkeleton key={i} />
          ))}
        </div>
      ) : markets.length === 0 ? (
        <p className="text-gray-500 text-center py-16">
          No markets found. Try changing your filters.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {markets.map((m) => (
            <MarketCard key={m.market_id} market={m} />
          ))}
        </div>
      )}

      <div ref={sentinelRef} className="h-4" aria-hidden="true" />
      {isFetchingNextPage && (
        <p className="text-gray-400 text-center text-sm">Loading more markets…</p>
      )}
    </>
  );
}
