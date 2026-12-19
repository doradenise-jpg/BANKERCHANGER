import type { Meta, StoryObj } from '@storybook/react';
import { fn } from '@storybook/test';
import { marketFixture } from '../../../.storybook/marketFixture';
import type { Bet } from '../../types';
import { BetHistoryTable } from './BetHistoryTable';
import { BetHistoryTableSkeleton } from './BetHistoryTableSkeleton';

const bets: Bet[] = [
  {
    id: 'bet-1',
    tx_hash: 'tx-active',
    market_id: marketFixture.market_id,
    side: 'fighter_a',
    amount_xlm: 10,
    status: 'open',
    placed_at: '2029-06-01T12:00:00.000Z',
    payout: null,
    claimed: false,
  },
  {
    id: 'bet-2',
    tx_hash: 'tx-claimable',
    market_id: marketFixture.market_id,
    side: 'fighter_a',
    amount_xlm: 10,
    status: 'resolved',
    placed_at: '2029-06-01T12:00:00.000Z',
    payout: '25.00',
    claimed: false,
  },
  {
    id: 'bet-3',
    tx_hash: 'tx-claimed',
    market_id: marketFixture.market_id,
    side: 'fighter_a',
    amount_xlm: 10,
    status: 'resolved',
    placed_at: '2029-06-01T12:00:00.000Z',
    payout: '25.00',
    claimed: true,
  },
  {
    id: 'bet-4',
    tx_hash: 'tx-lost',
    market_id: marketFixture.market_id,
    side: 'fighter_b',
    amount_xlm: 10,
    status: 'resolved',
    placed_at: '2029-06-01T12:00:00.000Z',
    payout: '0',
    claimed: false,
  },
  {
    id: 'bet-5',
    tx_hash: 'tx-refund',
    market_id: marketFixture.market_id,
    side: 'fighter_a',
    amount_xlm: 10,
    status: 'cancelled',
    placed_at: '2029-06-01T12:00:00.000Z',
    payout: '-10',
    claimed: false,
  },
];

const meta = {
  title: 'Components/BetHistoryTable',
  component: BetHistoryTable,
  args: {
    bets,
    markets: { [marketFixture.market_id]: marketFixture },
    onClaim: fn(),
    onRefund: fn(),
  },
  parameters: {
    docs: {
      description: {
        component: 'Paginated, filterable, and sortable table of the user\'s bets with claim and refund actions.',
      },
    },
  },
} satisfies Meta<typeof BetHistoryTable>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Empty: Story = { args: { bets: [] } };
export const Loading: Story = {
  render: () => <BetHistoryTableSkeleton />,
};
