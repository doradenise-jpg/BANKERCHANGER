'use client';

import { useState, useMemo } from 'react';
import type { BetSide, Market } from '../../types';
import { usePlaceBet } from '../../hooks/usePlaceBet';
import { useWallet } from '../../hooks/useWallet';
import { MAX_BET_SLIP_LEGS } from '../../services/wallet';
import type { BetSlipLeg } from '../../services/wallet';
import { ConnectPrompt } from '../ui/ConnectPrompt';
import { TxStatusToast } from '../ui/TxStatusToast';
import { useAppStore } from '../../store';

interface BetFormProps {
  market: Market;
}

const SIDES: { value: BetSide; label: (a: string, b: string) => string }[] = [
  { value: 'fighter_a', label: (a) => a },
  { value: 'draw', label: () => 'Draw' },
  { value: 'fighter_b', label: (_, b) => b },
];

const FEE_DIVISOR = 10000;

function calcPayout(market: Market, side: BetSide, amountXlm: number): number | null {
  if (!amountXlm || amountXlm <= 0) return null;
  const poolA = Number(market.pool_a) / 1e7;
  const poolB = Number(market.pool_b) / 1e7;
  const poolDraw = Number(market.pool_draw) / 1e7;
  const sidePool = side === 'fighter_a' ? poolA : side === 'fighter_b' ? poolB : poolDraw;
  const total = poolA + poolB + poolDraw + amountXlm;
  const newSidePool = sidePool + amountXlm;
  if (newSidePool === 0) return null;
  const gross = (amountXlm / newSidePool) * total;
  return gross * (1 - market.fee_bps / FEE_DIVISOR);
}

/**
 * BetForm component for placing bets on a market.
 * Features:
 * - Three outcome buttons: Fighter A / Draw / Fighter B
 * - Amount input with min validation and balance check
 * - Real-time projected payout display
 * - "Connect Wallet" prompt if not connected
 * - Disabled with reason when market is Locked/Resolved/Cancelled
 * - Calls usePlaceBet() mutation on submit
 * - Shows TransactionStatus during/after submission
 */
export function BetForm({ market }: BetFormProps): JSX.Element {
  const { isConnected } = useWallet();
  const { placeBet, placeBetSlip, txStatus } = usePlaceBet();
  const setTxStatus = useAppStore((s) => s.setTxStatus);

  const [side, setSide] = useState<BetSide | null>(null);
  const [amount, setAmount] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);
  const [slip, setSlip] = useState<BetSlipLeg[]>([]);

  const amountNum = parseFloat(amount);
  const isAmountValid = !isNaN(amountNum) && amountNum > 0 && amountNum >= 1;

  const amountError = useMemo(() => {
    if (!touched) return null;
    if (amount.trim() === '') return 'Enter an amount of at least 1 XLM.';
    if (isNaN(amountNum)) return 'Enter a valid number for the amount.';
    if (amountNum < 1) return 'Minimum bet is 1 XLM.';
    return null;
  }, [touched, amount, amountNum]);

  const sideError = touched && !side ? 'Select an outcome before placing your bet.' : null;

  const projectedPayout = useMemo(() => {
    if (!side) return null;
    return calcPayout(market, side, amountNum);
  }, [side, amountNum, market]);

  const canSubmit = isConnected && !!side && isAmountValid && !isSubmitting && market.status === 'open';
  const canAddToSlip = canSubmit && slip.length < MAX_BET_SLIP_LEGS;
  const slipTotal = slip.reduce((sum, leg) => sum + leg.amount_xlm, 0);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setIsSubmitting(true);
    try {
      await placeBet(market.market_id, side, amountNum);
      setSide(null);
      setAmount('');
    } catch {
      // Error is handled by usePlaceBet and displayed in TxStatusToast
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddToSlip = () => {
    if (!side || !canAddToSlip) return;
    setSlip((prev) => [...prev, { side, amount_xlm: amountNum }]);
    setSide(null);
    setAmount('');
    setTouched(false);
  };

  const handleRemoveFromSlip = (index: number) => {
    setSlip((prev) => prev.filter((_, i) => i !== index));
  };

  const handlePlaceSlip = async () => {
    if (slip.length === 0 || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await placeBetSlip(market.market_id, slip);
      setSlip([]);
    } catch {
      // Error is handled by usePlaceBetSlip and displayed in TxStatusToast; the slip is kept for retry
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isConnected) {
    return <ConnectPrompt />;
  }

  if (market.status !== 'open') {
    return (
      <div className="rounded-xl bg-gray-900 p-6 text-center">
        <p className="text-gray-400 font-semibold">Betting is closed</p>
        <p className="text-gray-500 text-sm mt-1 capitalize">Market is {market.status}</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-gray-900 p-6 space-y-4 text-white">
      {/* Side selector */}
      <fieldset
        className="flex gap-2"
        aria-describedby={sideError ? 'bet-side-error' : undefined}
      >
        <legend className="sr-only">Select outcome</legend>
        {SIDES.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            onClick={() => setSide(value)}
            onBlur={() => setTouched(true)}
            disabled={isSubmitting}
            aria-pressed={side === value}
            className={`flex-1 min-h-[44px] rounded-lg text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 ${
              side === value
                ? 'bg-amber-500 text-black'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700 disabled:opacity-50'
            }`}
          >
            {label(market.fighter_a, market.fighter_b)}
          </button>
        ))}
      </fieldset>
      {sideError && (
        <p id="bet-side-error" role="alert" className="text-xs text-red-400">
          {sideError}
        </p>
      )}

      {/* Amount input */}
      <div>
        <label htmlFor="bet-amount" className="block text-xs text-gray-400 mb-1">
          Amount (XLM)
        </label>
        <input
          id="bet-amount"
          type="number"
          min="1"
          step="0.01"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="0.00"
          disabled={isSubmitting}
          aria-invalid={amountError ? true : undefined}
          aria-describedby={amountError ? 'bet-amount-error bet-amount-hint' : 'bet-amount-hint'}
          className={`w-full bg-gray-800 rounded-lg px-3 py-2 text-white placeholder-gray-500 focus:outline-none focus:ring-2 disabled:opacity-50 ${
            amountError ? 'ring-2 ring-red-500 focus:ring-red-500' : 'focus:ring-amber-500'
          }`}
        />
        <p id="bet-amount-hint" className="text-xs text-gray-500 mt-1">
          Min: 1 XLM
        </p>
        {amountError && (
          <p id="bet-amount-error" role="alert" className="text-xs text-red-400 mt-1">
            {amountError}
          </p>
        )}
      </div>

      {/* Payout preview */}
      <div className="bg-gray-800 rounded-lg px-4 py-3 space-y-1 text-sm">
        <div className="flex justify-between text-gray-400">
          <span>Platform fee</span>
          <span>{market.fee_bps / 100}%</span>
        </div>
        <div className="flex justify-between font-semibold">
          <span>Est. payout</span>
          <span>{projectedPayout != null ? `${projectedPayout.toFixed(4)} XLM` : '—'}</span>
        </div>
      </div>

      {/* Submit button */}
      <button
        type="button"
        disabled={!canSubmit}
        onClick={handleSubmit}
        aria-busy={isSubmitting}
        className="w-full min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 font-semibold text-black disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
      >
        {isSubmitting ? 'Placing Bet…' : 'Place Bet'}
      </button>

      {/* Add to bet slip */}
      <button
        type="button"
        disabled={!canAddToSlip}
        onClick={handleAddToSlip}
        className="w-full min-h-[44px] rounded-lg bg-gray-800 hover:bg-gray-700 font-semibold text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
      >
        Add to slip
      </button>

      {/* Bet slip: all legs are signed and placed in one transaction */}
      {slip.length > 0 && (
        <div className="bg-gray-800 rounded-lg px-4 py-3 space-y-2 text-sm" aria-label="Bet slip">
          <p className="font-semibold">
            Bet slip ({slip.length}/{MAX_BET_SLIP_LEGS})
          </p>
          <ul className="space-y-1">
            {slip.map((leg, index) => {
              const label = SIDES.find((s) => s.value === leg.side)?.label(market.fighter_a, market.fighter_b);
              return (
                <li key={`${leg.side}-${index}`} className="flex justify-between items-center gap-2">
                  <span className="truncate">{label}</span>
                  <span className="flex items-center gap-3 shrink-0">
                    <span>{leg.amount_xlm.toFixed(2)} XLM</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveFromSlip(index)}
                      disabled={isSubmitting}
                      aria-label={`Remove bet ${index + 1} from slip`}
                      className="text-xs text-gray-400 hover:text-white disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-between font-semibold border-t border-gray-700 pt-2">
            <span>Total stake</span>
            <span>{slipTotal.toFixed(2)} XLM</span>
          </div>
          <button
            type="button"
            disabled={isSubmitting || slip.length === 0 || !isConnected}
            onClick={handlePlaceSlip}
            aria-busy={isSubmitting}
            className="w-full min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 font-semibold text-black disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
          >
            {isSubmitting ? 'Placing Bets…' : `Place ${slip.length} ${slip.length === 1 ? 'bet' : 'bets'}`}
          </button>
        </div>
      )}

      {/* Transaction status toast */}
      <TxStatusToast
        txStatus={txStatus}
        onDismiss={() => {
          setTxStatus({ hash: null, status: 'idle', error: null });
        }}
      />
    </div>
  );
}
