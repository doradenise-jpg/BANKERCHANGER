import type { Meta, StoryObj } from '@storybook/react';
import { FighterCard } from './FighterCard';

const meta = {
  title: 'Components/Card/FighterCard',
  component: FighterCard,
  args: {
    name: 'Fighter A',
    odds: 5000,
    poolXlm: 1000000,
  },
  parameters: {
    docs: {
      description: {
        component: 'Per-fighter card showing avatar, implied odds, pool size, and the user\'s pick or winner state.',
      },
    },
  },
} satisfies Meta<typeof FighterCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const UserBet: Story = { args: { isUserBet: true } };
export const Winner: Story = { args: { isWinner: true, odds: 7500 } };
export const NoPool: Story = { args: { odds: 0, poolXlm: 0 } };
