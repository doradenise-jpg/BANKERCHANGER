import type { Meta, StoryObj } from '@storybook/react';
import { marketFixture } from '../../../.storybook/marketFixture';
import { OddsDisplay } from './OddsDisplay';

const meta = {
  title: 'Components/OddsDisplay',
  component: OddsDisplay,
  args: {
    pool_a: marketFixture.pool_a,
    pool_b: marketFixture.pool_b,
    pool_draw: marketFixture.pool_draw,
    fee_bps: marketFixture.fee_bps,
    fighter_a: marketFixture.fighter_a,
    fighter_b: marketFixture.fighter_b,
  },
  parameters: {
    docs: {
      description: {
        component: 'Parimutuel multipliers and implied probabilities for fighter A, draw, and fighter B.',
      },
    },
  },
} satisfies Meta<typeof OddsDisplay>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const NoBets: Story = {
  args: { pool_a: '0', pool_b: '0', pool_draw: '0' },
};
