'use client';

import { useWallet } from '../../hooks/useWallet';
import { WalletInstallGuide } from './WalletInstallGuide';

interface ConnectPromptProps {
  message?: string;
}

export function ConnectPrompt({ message = 'Connect your Freighter wallet to place bets' }: ConnectPromptProps): JSX.Element {
  const { connect, availableWallets } = useWallet();

  return (
    <div className="rounded-xl bg-gray-900 p-6 text-center space-y-3">
      <p className="text-gray-300 text-sm">{message}</p>
      {!availableWallets?.freighter && <WalletInstallGuide />}
      <button
        type="button"
        onClick={connect}
        aria-label="Connect your Freighter wallet"
        className="w-full min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 font-semibold text-black focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
      >
        Connect Wallet
      </button>
    </div>
  );
}