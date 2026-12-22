import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  fetchMarkets,
  type MarketFilters,
  type PaginationParams,
} from '../../services/api';

export function useMarkets(filters?: MarketFilters, pagination?: PaginationParams) {
  return useQuery({
    queryKey: ['markets', filters ?? {}, pagination ?? {}],
    queryFn: () => fetchMarkets(filters, pagination),
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * Infinite-scroll variant of useMarkets: each page is appended to the list
 * instead of replacing it. Call fetchNextPage when the user reaches the bottom.
 */
export function useInfiniteMarkets(filters: MarketFilters | undefined, limit: number) {
  return useInfiniteQuery({
    queryKey: ['markets', 'infinite', filters ?? {}, limit],
    queryFn: ({ pageParam }) => fetchMarkets(filters, { page: pageParam, limit }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.limit < lastPage.total ? lastPage.page + 1 : undefined,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}
