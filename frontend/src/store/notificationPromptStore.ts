// ============================================================
// BANKERCHANGER — Notification permission prompt state
// Opens the one-time "notify me when markets settle" prompt
// after the user's first successful bet.
// ============================================================

import { create } from 'zustand';

const PROMPTED_KEY = 'bankerchanger_notif_prompted';

interface NotificationPromptState {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

export const useNotificationPromptStore = create<NotificationPromptState>()((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
}));

/**
 * Shows the notification prompt once, and only if the browser supports
 * notifications and the user has not yet granted or denied permission.
 * Called after a bet is confirmed on-chain.
 */
export function offerNotificationsAfterFirstBet(): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'default') return;

  try {
    if (window.localStorage.getItem(PROMPTED_KEY)) return;
    window.localStorage.setItem(PROMPTED_KEY, '1');
  } catch {
    // Storage unavailable (e.g. privacy mode): skip the prompt rather than risk repeating it
    return;
  }

  useNotificationPromptStore.getState().open();
}
