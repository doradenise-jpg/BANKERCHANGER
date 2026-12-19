import type { Decorator, Meta, StoryObj } from '@storybook/react';
import { marketFixture } from '../../../.storybook/marketFixture';
import { useAppStore } from '../../store';
import { useWalletStore } from '../../store/walletStore';
import type { TxStatus } from '../../types';
import { BetPanel } from './BetPanel';
import { BetPanelSkeleton } from './BetPanelSkeleton';

const IDLE: TxStatus = { hash: null, status: 'idle', error: null };

// BetPanel reads wallet and transaction state from global stores, so each story sets them explicitly.
const withPanelState = (connected: boolean, lastTxStatus: TxStatus = IDLE): Decorator => (Story) => {
  useWalletStore.setState(
    connected
      ? { address: 'GBTESTADDRESS', balance: 1000, isConnected: true }
      : { address: null, balance: null, isConnected: false },
  );
  useAppStore.setState({ lastTxStatus });
  return <Story />;
};

const meta = {
  title: 'Components/BetPanel',
  component: BetPanel,
  args: { market: marketFixture },
  parameters: {
    docs: {
      description: {
        component: 'Outcome and amount selection for placing a bet, with payout preview and transaction status.',
      },
    },
  },
} satisfies Meta<typeof BetPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ConnectWallet: Story = {
  decorators: [withPanelState(false)],
};
export const Default: Story = {
  decorators: [withPanelState(true)],
};
export const Submitting: Story = {
  decorators: [withPanelState(true, { hash: null, status: 'signing', error: null })],
};
export const TransactionError: Story = {
  decorators: [withPanelState(true, { hash: null, status: 'error', error: 'Transaction was rejected' })],
};
export const Closed: Story = {
  decorators: [withPanelState(true)],
  args: { market: { ...marketFixture, status: 'locked' } },
};
export const Loading: Story = {
  render: () => <BetPanelSkeleton />,
};
