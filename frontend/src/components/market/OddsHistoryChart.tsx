'use client';

import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useOddsHistory } from '../../hooks/queries/useOddsHistory';

interface OddsHistoryChartProps {
  marketId: string;
  fighterA: string;
  fighterB: string;
}

/** Matches the colours used by MarketOddsBar */
const COLOR_A = '#2563eb';
const COLOR_B = '#dc2626';
const COLOR_DRAW = '#eab308';

function toPercent(basisPoints: number): number {
  return Math.round(basisPoints) / 100;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function OddsHistoryChart({ marketId, fighterA, fighterB }: OddsHistoryChartProps): JSX.Element {
  const { data, isLoading, isError } = useOddsHistory(marketId);

  const points = (data ?? []).map((p) => ({
    time: formatTime(p.placed_at),
    [fighterA]: toPercent(p.odds_a),
    [fighterB]: toPercent(p.odds_b),
    Draw: toPercent(p.odds_draw),
  }));
  const hasDraw = points.some((p) => p.Draw > 0);

  return (
    <section className="bg-gray-900 rounded-xl p-4 space-y-3">
      <h2 className="text-sm font-semibold text-white">Odds movement</h2>
      {isLoading ? (
        <p className="text-sm text-gray-400">Loading odds history…</p>
      ) : isError ? (
        <p className="text-sm text-gray-400">Failed to load odds history.</p>
      ) : points.length === 0 ? (
        <p className="text-sm text-gray-400">No odds movement yet.</p>
      ) : (
        <div className="h-64 w-full" role="img" aria-label="Odds movement chart">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="#374151" strokeDasharray="3 3" />
              <XAxis dataKey="time" stroke="#9ca3af" fontSize={12} />
              <YAxis stroke="#9ca3af" fontSize={12} unit="%" domain={[0, 100]} />
              <Tooltip formatter={(value: number) => `${value.toFixed(2)}%`} />
              <Legend />
              <Line type="monotone" dataKey={fighterA} stroke={COLOR_A} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey={fighterB} stroke={COLOR_B} dot={false} isAnimationActive={false} />
              {hasDraw && (
                <Line type="monotone" dataKey="Draw" stroke={COLOR_DRAW} dot={false} isAnimationActive={false} />
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
