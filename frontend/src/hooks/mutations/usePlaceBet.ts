// ============================================================
// BANKERCHANGER — usePlaceBet Hook
// Mutation hook for signing and broadcasting place_bet transactions
// with optimistic UI updates and error rollback
// ============================================================

import { useCallback, useState, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { InfiniteData } from '@tanstack/react-query';
import type { Bet, BetSide, Portfolio, TxStatus } from '../../types';
import type { BetsPage } from '../../services/api';
import { submitBetWithStages, submitBetSlipWithStages } from '../../services/wallet';
import type { BetSlipLeg } from '../../services/wallet';
import { useAppStore } from '../../store';
import { offerNotificationsAfterFirstBet } from '../../store/notificationPromptStore';
import { useToast } from '../../components/ui/ToastProvider';
import { useWallet } from '../useWallet';

export interface UsePlaceBetResult {
  placeBet: (market_id: string, side: BetSide, amount_xlm: number) => Promise<void>;
  placeBetSlip: (market_id: string, legs: BetSlipLeg[]) => Promise<void>;
  txStatus: TxStatus;
  txHash: string | null;
  error: string | null;
  isLoading: boolean;
  isPending: boolean;
  reset: () => void;
}

interface PlaceBetVariables {
  market_id: string;
  side: BetSide;
  amount_xlm: number;
}

interface MutationContext {
  previousPortfolio?: Portfolio;
  previousBets?: InfiniteData<BetsPage>;
  timeoutId?: NodeJS.Timeout;
}

/**
 * Mutation hook for placing a bet on a market.
 * Manages state machine: idle → signing → broadcasting → confirming → success | error
 * Optimistically updates user state, and rolls back with a toast on error.
 */
export function usePlaceBet(): UsePlaceBetResult {
  const [txStatus, setTxStatus] = useState<TxStatus>({ hash: null, status: 'idle', error: null });
  const [error, setError] = useState<string | null>(null);
  const { setTxStatus: setAppTxStatus } = useAppStore();
  const { address } = useWallet();
  const queryClient = useQueryClient();
  const toast = useToast();
  const optimisticTimerRef = useRef<NodeJS.Timeout | null>(null);

  const mutation = useMutation<string, Error, PlaceBetVariables, MutationContext>({
    mutationFn: async ({ market_id, side, amount_xlm }) => {
      return await submitBetWithStages(market_id, side, amount_xlm, (stage) => {
        if (stage === 'signing') {
          setTxStatus({ hash: null, status: 'signing', error: null });
        } else if (stage === 'broadcasting') {
          setTxStatus({ hash: null, status: 'broadcasting', error: null });
        } else if (stage === 'confirming') {
          setTxStatus({ hash: null, status: 'confirming', error: null });
        }
      });
    },
    onMutate: async ({ market_id, side, amount_xlm }) => {
      // Cancel any outgoing refetches so they don't overwrite our optimistic update
      await queryClient.cancelQueries({ queryKey: ['portfolio', address] });
      await queryClient.cancelQueries({ queryKey: ['bets', address] });

      // Snapshot the previous value
      const previousPortfolio = queryClient.getQueryData<Portfolio>(['portfolio', address]);
      const previousBets = queryClient.getQueryData<InfiniteData<BetsPage>>(['bets', address]);
      const optimisticBet: Bet | null = address
        ? {
            id: -Date.now(), // negative id marks the bet as pending (see isPendingBet)
            market_id,
            bettor_address: address,
            side,
            amount: Math.round(amount_xlm * 10_000_000).toString(),
            amount_xlm,
            placed_at: new Date().toISOString(),
            claimed: false,
            claimed_at: null,
            payout: null,
            tx_hash: '',
            ledger_sequence: 0,
          }
        : null;

      // Optimistically update portfolio state
      if (previousPortfolio && optimisticBet) {
        queryClient.setQueryData<Portfolio>(['portfolio', address], (old) => {
          if (!old) return old;
          return {
            ...old,
            total_staked_xlm: old.total_staked_xlm + amount_xlm,
            active_bets: [optimisticBet, ...old.active_bets],
          };
        });
      }

      if (previousBets && optimisticBet) {
        queryClient.setQueryData<InfiniteData<BetsPage>>(['bets', address], (old) => {
          if (!old) return old;
          return {
            ...old,
            pages: old.pages.map((page, index) => {
              if (index !== 0) return page;
              return {
                ...page,
                bets: [optimisticBet, ...page.bets],
                total: page.total === undefined ? undefined : page.total + 1,
              };
            }),
          };
        });
      }

      // Ensure no lingering optimistic state after 5 seconds regardless of outcome
      const timeoutId = setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['portfolio', address] });
        queryClient.invalidateQueries({ queryKey: ['bets', address] });
      }, 5000);
      optimisticTimerRef.current = timeoutId;

      return { previousPortfolio, previousBets, timeoutId };
    },
    onError: (err, variables, context) => {
      const msg = err?.message ?? 'Transaction failed';
      setError(msg);
      setTxStatus({ hash: null, status: 'error', error: msg });
      setAppTxStatus({ hash: null, status: 'error', error: msg });

      // Rollback to snapshot
      if (context?.previousPortfolio) {
        queryClient.setQueryData(['portfolio', address], context.previousPortfolio);
      }
      if (context?.previousBets) {
        queryClient.setQueryData(['bets', address], context.previousBets);
      }

      // Invalidate queries to prevent stale odds and portfolio state
      if (variables?.market_id) {
        queryClient.invalidateQueries({ queryKey: ['market', variables.market_id] });
      }
      if (address) {
        queryClient.invalidateQueries({ queryKey: ['portfolio', address] });
      }

      // Notify user of rollback with informative message
      toast.error(`Bet failed: ${msg}. Your balance has been restored.`);
    },
    onSuccess: (hash, { market_id }) => {
      setTxStatus({ hash, status: 'success', error: null });
      setAppTxStatus({ hash, status: 'success', error: null });

      // Invalidate relevant query caches
      queryClient.invalidateQueries({ queryKey: ['portfolio', address] });
      queryClient.invalidateQueries({ queryKey: ['bets', address] });
      queryClient.invalidateQueries({ queryKey: ['market', market_id] });

      // Offer settlement notifications once, after the user's first confirmed bet
      offerNotificationsAfterFirstBet();
    },
    onSettled: (_data, _error, _variables, context) => {
      if (context?.timeoutId) {
        clearTimeout(context.timeoutId);
      }
      if (optimisticTimerRef.current) {
        clearTimeout(optimisticTimerRef.current);
        optimisticTimerRef.current = null;
      }
    },
  });

  const placeBet = useCallback(
    async (market_id: string, side: BetSide, amount_xlm: number) => {
      setError(null);
      setTxStatus({ hash: null, status: 'signing', error: null });
      await mutation.mutateAsync({ market_id, side, amount_xlm });
    },
    [mutation],
  );

  /**
   * Places a whole bet slip with a single wallet signature.
   * Does not optimistically update the portfolio; queries are invalidated on success.
   * Rejects on failure so the caller can keep the slip for a retry.
   */
  const placeBetSlip = useCallback(
    async (market_id: string, legs: BetSlipLeg[]) => {
      setError(null);
      setTxStatus({ hash: null, status: 'signing', error: null });
      try {
        const hash = await submitBetSlipWithStages(market_id, legs, (stage) => {
          setTxStatus({ hash: null, status: stage, error: null });
        });
        setTxStatus({ hash, status: 'success', error: null });
        setAppTxStatus({ hash, status: 'success', error: null });
        queryClient.invalidateQueries({ queryKey: ['portfolio', address] });
        queryClient.invalidateQueries({ queryKey: ['bets', address] });
        queryClient.invalidateQueries({ queryKey: ['market', market_id] });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Transaction failed';
        setError(msg);
        setTxStatus({ hash: null, status: 'error', error: msg });
        setAppTxStatus({ hash: null, status: 'error', error: msg });
        toast.error(`Bet slip failed: ${msg}. No bets were placed.`);
        throw err;
      }
    },
    [address, queryClient, setAppTxStatus, toast],
  );

  const reset = useCallback(() => {
    setTxStatus({ hash: null, status: 'idle', error: null });
    setError(null);
    setAppTxStatus({ hash: null, status: 'idle', error: null });
    mutation.reset();
  }, [setAppTxStatus, mutation]);

  return {
    placeBet,
    placeBetSlip,
    txStatus,
    txHash: txStatus.hash,
    error,
    isLoading: mutation.isPending,
    isPending: mutation.isPending,
    reset,
  };
}
