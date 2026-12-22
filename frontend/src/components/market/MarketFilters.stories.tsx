import type { Meta, StoryObj } from '@storybook/react';
import { MarketFilters } from './MarketFilters';

const meta = {
  title: 'Components/MarketFilters',
  component: MarketFilters,
  parameters: {
    docs: {
      description: {
        component: 'Status tabs, fighter search, and sort controls that sync market list state to the URL.',
      },
    },
  },
} satisfies Meta<typeof MarketFilters>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
