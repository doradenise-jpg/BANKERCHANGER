'use client';

import { useNotificationPromptStore } from '../../store/notificationPromptStore';

/**
 * Asks the user whether they want browser notifications when their markets settle.
 * Rendered once in the root layout; opened by offerNotificationsAfterFirstBet().
 */
export function NotificationPermissionPrompt(): JSX.Element {
  const isOpen = useNotificationPromptStore((state) => state.isOpen);
  const close = useNotificationPromptStore((state) => state.close);

  if (!isOpen) return <></>;

  const handleEnable = async (): Promise<void> => {
    close();
    try {
      await Notification.requestPermission();
    } catch {
      // Permission request failed or was unsupported; nothing further to do
    }
  };

  return (
    <div
      role="dialog"
      aria-labelledby="notification-prompt-title"
      className="fixed bottom-4 left-4 z-50 max-w-sm w-full bg-gray-900 text-white rounded-xl shadow-xl p-4"
    >
      <h2 id="notification-prompt-title" className="text-sm font-semibold">
        Get notified when your markets settle?
      </h2>
      <p className="mt-1 text-xs text-gray-400">
        Allow browser notifications to hear when a market you bet on is resolved.
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={close}
          className="rounded-lg px-3 py-2 text-sm text-gray-300 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
        >
          Not now
        </button>
        <button
          type="button"
          onClick={handleEnable}
          className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-gray-900 hover:bg-gray-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
        >
          Turn on notifications
        </button>
      </div>
    </div>
  );
}
