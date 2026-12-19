/**
 * E2E: Full bet placement flow
 *
 * Mocks:
 *   - GET /api/markets          → returns a single open market
 *   - GET /api/markets/:id      → returns the same market
 *   - window.freighter          → simulates Freighter extension
 *   - POST /api/tx (or Horizon) → mocked via route interception
 *   - GET /api/bets/:address    → bets the backend has indexed for the wallet
 *   - GET /api/portfolio/:address → portfolio summary built from indexed bets
 *
 * Flow: home → market detail → connect wallet → place bet → bet history
 */

import { afterAll, test, expect, Page } from '@playwright/test';
import { cleanupE2eData } from './cleanup';

afterAll(cleanupE2eData);

// ── Fixtures ─────────────────────────────────────────────────────────────────

const MOCK_MARKET = {
  market_id: 'e2e_test_mkt-001',
  match_id: 'e2e_test_match-001',
  fighter_a: 'Canelo Alvarez',
  fighter_b: 'Gennady Golovkin',
  weight_class: 'Super-Middleweight',
  title_fight: true,
  venue: 'T-Mobile Arena',
  scheduled_at: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(), // 3h from now
  status: 'open',
  outcome: null,
  pool_a: '500000000',   // 50 XLM
  pool_b: '300000000',   // 30 XLM
  pool_draw: '200000000', // 20 XLM
  total_pool: '1000000000',
  odds_a: 5000,
  odds_b: 3000,
  odds_draw: 2000,
  fee_bps: 200,
};

const MOCK_TX_HASH = 'abc123def456abc123def456abc123def456abc123def456abc123def456abc1';
const MOCK_ADDRESS = 'GABC1234WXYZ5678GABC1234WXYZ5678GABC1234WXYZ5678GABC1234WXYZ';

// Bet as the backend returns it once the indexer has recorded the on-chain tx
const INDEXED_BET = {
  id: 1,
  market_id: MOCK_MARKET.market_id,
  bettor_address: MOCK_ADDRESS,
  side: 'fighter_a',
  amount: '100000000',
  amount_xlm: 10,
  placed_at: new Date().toISOString(),
  claimed: false,
  claimed_at: null,
  payout: null,
  tx_hash: MOCK_TX_HASH,
  ledger_sequence: 1,
};

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Registers API mocks. Returns the list of bets the backend "has indexed" for
 * MOCK_ADDRESS; the test pushes to it once the tx is confirmed, mirroring the
 * indexer catching up after the on-chain write.
 */
async function mockApiRoutes(page: Page) {
  const indexedBets: Array<typeof INDEXED_BET> = [];

  await page.route('**/api/markets', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ markets: [MOCK_MARKET], total: 1, page: 1, limit: 20 }),
    }),
  );

  await page.route(`**/api/markets/${MOCK_MARKET.market_id}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_MARKET),
    }),
  );

  // Mock any Stellar/Horizon tx submission
  await page.route('**/transactions', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ hash: MOCK_TX_HASH, successful: true }),
    }),
  );

  await page.route(`**/api/bets/${MOCK_ADDRESS}*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        bets: indexedBets,
        total: indexedBets.length,
        nextCursor: null,
        limit: 25,
      }),
    }),
  );

  await page.route(`**/api/portfolio/${MOCK_ADDRESS}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        total_staked_xlm: indexedBets.reduce((sum, bet) => sum + bet.amount_xlm, 0),
        active_bets: indexedBets,
        past_bets: [],
        pending_claims: [],
      }),
    }),
  );

  return indexedBets;
}

async function mockFreighter(page: Page) {
  await page.addInitScript((address) => {
    (window as any).freighter = {
      isConnected: () => Promise.resolve(true),
      getPublicKey: () => Promise.resolve(address),
      signTransaction: (_xdr: string) => Promise.resolve('SIGNED_XDR_PLACEHOLDER'),
      getNetwork: () => Promise.resolve('TESTNET'),
    };
  }, MOCK_ADDRESS);
}

// ── Test ──────────────────────────────────────────────────────────────────────

test('complete bet placement flow', async ({ page }) => {
  const indexedBets = await mockApiRoutes(page);
  await mockFreighter(page);

  // 1. Navigate to home — verify market list loads
  await page.goto('/');
  await expect(page.getByText('Canelo Alvarez')).toBeVisible();
  await expect(page.getByText('Gennady Golovkin')).toBeVisible();

  // 2. Click market card — verify detail page loads
  await page.getByRole('link', { name: /Canelo Alvarez/i }).first().click();
  await page.waitForURL(`**/markets/${MOCK_MARKET.market_id}`);
  await expect(page.getByText('Canelo Alvarez')).toBeVisible();
  await expect(page.getByText('Gennady Golovkin')).toBeVisible();

  // 3. Connect wallet — mock Freighter connection
  await page.getByRole('button', { name: /connect wallet/i }).first().click();
  // Wait for address to appear (truncated: first4...last4)
  await expect(page.getByText(/GABC.*WXYZ/i)).toBeVisible({ timeout: 5000 });

  // 4. Select Fighter A in BetPanel
  await page.getByRole('button', { name: /Canelo Alvarez/i }).click();

  // 5. Enter 10 XLM
  await page.getByPlaceholder('0.00').fill('10');

  // 6. Verify estimated payout appears
  await expect(page.getByText(/Est\. payout/i)).toBeVisible();
  await expect(page.getByText(/XLM/)).toBeVisible();

  // 7. Click "Place Bet" — verify confirm modal opens
  await page.getByRole('button', { name: /place bet/i }).click();
  await expect(page.getByRole('heading', { name: /confirm bet/i })).toBeVisible();
  await expect(page.getByText('Canelo Alvarez')).toBeVisible();
  await expect(page.getByText('10 XLM')).toBeVisible();

  // 8. Click "Confirm Bet" — mock Stellar tx submission
  await page.getByRole('button', { name: /confirm bet/i }).click();

  // 9. Verify TxStatusToast shows success with tx hash
  await expect(page.getByText(/bet placed/i)).toBeVisible({ timeout: 10000 });
  await expect(page.getByText(MOCK_TX_HASH.slice(0, 12))).toBeVisible();

  // 10. Backend indexes the confirmed bet
  indexedBets.push(INDEXED_BET);

  // 11. Open bet history — verify the new bet is listed with market, amount and status
  await page.goto('/portfolio');
  await expect(page.getByRole('heading', { name: /bet history/i })).toBeVisible();
  const betRow = page.getByRole('row').filter({ hasText: 'Canelo Alvarez vs Gennady Golovkin' });
  await expect(betRow).toHaveCount(1);
  await expect(betRow.getByRole('cell', { name: '10 XLM' })).toBeVisible();
  await expect(betRow.getByRole('cell', { name: 'Active' })).toBeVisible();
});
