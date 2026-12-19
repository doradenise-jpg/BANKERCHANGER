'use client';

// ============================================================
// BANKERCHANGER — ShareMarketButtons Component
// Share a market on X (Twitter intent) or copy its link.
// ============================================================

import { useToast } from '../ui/ToastProvider';

interface ShareMarketButtonsProps {
  fighterA: string;
  fighterB: string;
  /** Implied probability in basis points (0–10000) */
  oddsA: number;
  oddsB: number;
  /** Absolute URL of the market detail page */
  url: string;
}

const BUTTON_CLASS =
  'min-h-[44px] px-3 rounded-lg bg-gray-800 hover:bg-gray-700 text-sm text-white flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-950 focus-visible:ring-amber-300';

export function ShareMarketButtons({
  fighterA,
  fighterB,
  oddsA,
  oddsB,
  url,
}: Readonly<ShareMarketButtonsProps>): JSX.Element {
  const toast = useToast();

  const text = `${fighterA} vs ${fighterB} — ${fighterA} ${(oddsA / 100).toFixed(1)}% / ${fighterB} ${(oddsB / 100).toFixed(1)}% on BANKERCHANGER`;

  const handleShare = () => {
    const intent = new URL('https://twitter.com/intent/tweet');
    intent.searchParams.set('text', text);
    intent.searchParams.set('url', url);
    window.open(intent.toString(), '_blank', 'noopener,noreferrer');
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Market link copied to clipboard');
    } catch {
      toast.error('Could not copy link. Please copy the URL from your address bar.');
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={handleShare} className={BUTTON_CLASS}>
        Share on X
      </button>
      <button type="button" onClick={handleCopy} className={BUTTON_CLASS}>
        Copy link
      </button>
    </div>
  );
}
