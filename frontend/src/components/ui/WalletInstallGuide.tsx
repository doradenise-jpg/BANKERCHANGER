'use client';

/**
 * Onboarding guide shown when the Freighter wallet extension is not detected.
 * Links to the Freighter and Albedo install pages with step-by-step instructions.
 */
export function WalletInstallGuide(): JSX.Element {
  return (
    <div className="text-left space-y-3">
      <div>
        <p className="text-sm font-semibold text-white mb-1">
          Install Freighter to use BANKERCHANGER
        </p>
        <p className="text-xs text-gray-400">
          Freighter is the recommended wallet extension for Stellar.
        </p>
      </div>

      <ol className="list-decimal list-inside space-y-1 text-xs text-gray-300">
        <li>Install the Freighter extension for your browser.</li>
        <li>Create or import a Stellar wallet in Freighter.</li>
        <li>Refresh this page, then click Connect Wallet.</li>
      </ol>

      <div className="flex flex-wrap gap-2">
        <a
          href="https://freighter.app"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center min-h-[36px] px-3 bg-amber-500 hover:bg-amber-400 text-black text-xs font-semibold rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 focus-visible:ring-amber-300"
        >
          Install Freighter
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        <a
          href="https://albedo.link"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center min-h-[36px] px-3 border border-gray-600 hover:bg-gray-800 text-gray-200 text-xs font-semibold rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 focus-visible:ring-amber-300"
        >
          Get Albedo
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
    </div>
  );
}
