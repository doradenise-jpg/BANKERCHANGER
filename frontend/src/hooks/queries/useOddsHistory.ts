import { useQuery } from '@tanstack/react-query';
import { fetchOddsHistory } from '../../services/api';

export function useOddsHistory(marketId: string) {
  return useQuery({
    queryKey: ['oddsHistory', marketId],
    queryFn: () => fetchOddsHistory(marketId),
    enabled: Boolean(marketId),
    refetchInterval: 10_000,
    staleTime: 5_000,
    gcTime: 5 * 60_000,
  });
}
