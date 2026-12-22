// ============================================================
// BANKERCHANGER — Wallet Service
// Manages Freighter wallet connection and Stellar transactions.
// ============================================================

import {
  Contract,
  Networks,
  SorobanRpc,
  TransactionBuilder,
  BASE_FEE,
  nativeToScVal,
  Address,
  xdr,
} from '@stellar/stellar-sdk';
import type { BetSide, CreateProposalParams, VoteType } from '../types';
import { xlmToStroops } from '../utils/xlmToStroops';

const NETWORK = process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? 'testnet';
export const HORIZON_URL =
  process.env.NEXT_PUBLIC_HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
export const SOROBAN_RPC_URL =
  process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ??
  (NETWORK === 'mainnet'
    ? 'https://soroban-rpc.stellar.org'
    : 'https://soroban-testnet.stellar.org');
export const NETWORK_PASSPHRASE =
  NETWORK === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

const WALLET_STORAGE_KEY = 'bankerchanger_wallet_address';
const WALLET_TYPE_STORAGE_KEY = 'bankerchanger_wallet_type';

/**
 * These session-scoped keys track the wallet provider's selected account and
 * which provider it came from. The wallet store separately persists the app's
 * public wallet state.
 */

// ─── Custom Errors ───────────────────────────────────────────────────────────

export class WalletNotInstalledError extends Error {
  constructor(message: string = 'No wallet extension found. Install Freighter at https://freighter.app') {
    super(message);
    this.name = 'WalletNotInstalledError';
  }
}

export class WalletConnectionError extends Error {
  constructor(message: string = 'User rejected wallet connection') {
    super(message);
    this.name = 'WalletConnectionError';
  }
}

export class WalletSignError extends Error {
  constructor(message: string = 'User rejected transaction signing') {
    super(message);
    this.name = 'WalletSignError';
  }
}

export const WALLET_TRANSACTION_CANCELLED_MESSAGE =
  'Transaction cancelled — you declined the request in Freighter';

export class WalletTransactionCancelledError extends Error {
  constructor() {
    super(WALLET_TRANSACTION_CANCELLED_MESSAGE);
    this.name = 'WalletTransactionCancelledError';
  }
}

function createWalletSignError(error: unknown): Error {
  if (
    error !== null &&
    typeof error === 'object' &&
    'name' in error &&
    error.name === 'UserDeclinedAccess'
  ) {
    return new WalletTransactionCancelledError();
  }

  return new WalletSignError(
    error instanceof Error ? error.message : 'User rejected transaction signing',
  );
}

export class TxSubmissionError extends Error {
  constructor(message: string, public readonly details?: unknown) {
    super(message);
    this.name = 'TxSubmissionError';
  }
}

// ─── Transaction helper with state callbacks ───────────────────────────────

export type TxStageCallback = (stage: 'signing' | 'broadcasting' | 'confirming') => void;

/**
 * Like buildAndSubmit but calls onStage at each phase so the UI can show granular status.
 * Phases: signing → broadcasting → confirming → returns hash
 */
async function buildAndSubmitWithStages(
  contractAddress: string,
  method: string,
  args: xdr.ScVal[],
  onStage: TxStageCallback,
): Promise<string> {
  const address = getConnectedAddress();
  if (!address) throw new Error('WalletNotConnected');

  const server = new SorobanRpc.Server(SOROBAN_RPC_URL);
  const account = await server.getAccount(address);
  const contract = new Contract(contractAddress);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const preparedTx = await server.prepareTransaction(tx);
  const txXdr = preparedTx.toXDR();

  const freighter = (window as any).freighter;
  if (!freighter) throw new Error('WalletNotInstalledError');

  // Phase 1: Signing
  onStage('signing');
  const signedTxXdr = await signTransactionWithActiveWallet(txXdr);

  // Phase 2: Broadcasting
  onStage('broadcasting');
  const submitRes = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE),
  );

  if (submitRes.status === 'ERROR') {
    throw new TxSubmissionError(
      `Network rejected transaction: ${submitRes.errorResult?.toString() || 'Unknown error'}`,
      submitRes.errorResult,
    );
  }

  // Phase 3: Confirming
  onStage('confirming');
  let getRes = await server.getTransaction(submitRes.hash);
  for (let i = 0; i < 20 && getRes.status === 'NOT_FOUND'; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    getRes = await server.getTransaction(submitRes.hash);
  }

  if (getRes.status !== 'SUCCESS') {
    throw new TxSubmissionError(
      `Transaction failed with status: ${getRes.status}`,
      getRes,
    );
  }

  return submitRes.hash;
}

// ─── Transaction helper ───────────────────────────────────────────────────────

async function buildAndSubmit(
  contractAddress: string,
  method: string,
  args: xdr.ScVal[],
): Promise<string> {
  return buildAndSubmitWithStages(contractAddress, method, args, () => {
    // No-op for backwards compatibility
  });
}

// ─── Wallet connection ────────────────────────────────────────────────────────

/** Returns which wallet extensions are installed in the current browser. */
export function detectWallets(): { freighter: boolean; albedo: boolean } {
  if (typeof window === 'undefined') return { freighter: false, albedo: false };
  return {
    freighter: !!(window as any).freighter,
    albedo: !!(window as any).albedo,
  };
}

export type WalletType = 'freighter' | 'albedo';

/**
 * Common interface each wallet provider implements. All connect and signing
 * code goes through this, so provider-specific calls live in one place.
 */
export interface WalletAdapter {
  readonly type: WalletType;
  readonly displayName: string;
  readonly installUrl: string;
  isInstalled(): boolean;
  /** Ask the user for access and return their public key. */
  requestPublicKey(): Promise<string>;
  /** Sign a transaction envelope XDR and return the signed XDR. */
  signTransaction(txXdr: string, networkPassphrase: string): Promise<string>;
}

const freighterAdapter: WalletAdapter = {
  type: 'freighter',
  displayName: 'Freighter',
  installUrl: 'https://freighter.app',
  isInstalled: () => !!(window as any).freighter,
  async requestPublicKey() {
    const freighter = (window as any).freighter;
    await freighter.requestAccess();
    const { publicKey } = await freighter.getPublicKey();
    return publicKey;
  },
  async signTransaction(txXdr, networkPassphrase) {
    const result = await (window as any).freighter.signTransaction(txXdr, { networkPassphrase });
    return result.signedTxXdr;
  },
};

const albedoAdapter: WalletAdapter = {
  type: 'albedo',
  displayName: 'Albedo',
  installUrl: 'https://albedo.link',
  isInstalled: () => !!(window as any).albedo,
  async requestPublicKey() {
    const { pubkey } = await (window as any).albedo.publicKey({ token: 'bankerchanger' });
    return pubkey;
  },
  async signTransaction(txXdr, networkPassphrase) {
    const network = networkPassphrase === Networks.PUBLIC ? 'public' : 'testnet';
    const result = await (window as any).albedo.tx({ xdr: txXdr, network, submit: false });
    return result.signed_envelope_xdr;
  },
};

const WALLET_ADAPTERS: Record<WalletType, WalletAdapter> = {
  freighter: freighterAdapter,
  albedo: albedoAdapter,
};

/** Order in which auto-detection prefers installed wallets. */
const WALLET_DETECTION_ORDER: WalletType[] = ['freighter', 'albedo'];

/** Returns the adapter for the provider the user connected with, defaulting to Freighter. */
function getActiveWalletAdapter(): WalletAdapter {
  const stored = typeof window === 'undefined' ? null : sessionStorage.getItem(WALLET_TYPE_STORAGE_KEY);
  return (stored && WALLET_ADAPTERS[stored as WalletType]) || freighterAdapter;
}

/** Returns which wallet extensions are installed in the current browser. */
export function detectWallets(): { freighter: boolean; albedo: boolean } {
  if (typeof window === 'undefined') return { freighter: false, albedo: false };
  return {
    freighter: freighterAdapter.isInstalled(),
    albedo: albedoAdapter.isInstalled(),
  };
}

async function connectWithAdapter(adapter: WalletAdapter): Promise<string> {
  if (!adapter.isInstalled()) {
    throw new WalletNotInstalledError(
      `${adapter.displayName} is not installed. Get it at ${adapter.installUrl}`,
    );
  }
  let publicKey: string;
  try {
    publicKey = await adapter.requestPublicKey();
  } catch (err) {
    throw new WalletConnectionError(
      err instanceof Error ? err.message : 'User rejected wallet connection',
    );
  }
  sessionStorage.setItem(WALLET_STORAGE_KEY, publicKey);
  sessionStorage.setItem(WALLET_TYPE_STORAGE_KEY, adapter.type);
  return publicKey;
}

/**
 * Connect to a specific wallet extension by name.
 * Used by the wallet selection modal so each button connects to the
 * wallet the user explicitly chose (#360).
 */
export async function connectWalletByType(type: WalletType): Promise<string> {
  if (typeof window === 'undefined') throw new Error('Browser only');

  const adapter = WALLET_ADAPTERS[type];
  if (!adapter) throw new WalletNotInstalledError();
  return connectWithAdapter(adapter);
}

export async function connectWallet(): Promise<string> {
  if (typeof window === 'undefined') throw new Error('Browser only');

  // Prefer the first installed wallet in detection order; Freighter wins if both exist
  const adapter = WALLET_DETECTION_ORDER.map((type) => WALLET_ADAPTERS[type]).find((a) =>
    a.isInstalled(),
  );
  if (!adapter) {
    throw new WalletNotInstalledError(
      'No wallet extension found. Install Freighter at https://freighter.app or Albedo at https://albedo.link',
    );
  }
  return connectWithAdapter(adapter);
}

export function disconnectWallet(): void {
  sessionStorage.removeItem(WALLET_STORAGE_KEY);
  sessionStorage.removeItem(WALLET_TYPE_STORAGE_KEY);
}

/**
 * Signs a transaction XDR with the wallet the user connected with.
 * Maps user rejections to the app's cancellation/sign errors.
 */
export async function signTransactionWithActiveWallet(txXdr: string): Promise<string> {
  const adapter = getActiveWalletAdapter();
  if (!adapter.isInstalled()) {
    throw new WalletNotInstalledError(
      `${adapter.displayName} is not installed. Get it at ${adapter.installUrl}`,
    );
  }
  try {
    return await adapter.signTransaction(txXdr, NETWORK_PASSPHRASE);
  } catch (error) {
    throw createWalletSignError(error);
  }
}

export function getConnectedAddress(): string | null {
  if (typeof window === 'undefined') return null;
  return sessionStorage.getItem(WALLET_STORAGE_KEY);
}

// ─── Contract invocations ─────────────────────────────────────────────────────

export async function submitBet(
  market_contract_address: string,
  side: BetSide,
  amount_xlm: number,
): Promise<string> {
  return buildAndSubmit(market_contract_address, 'place_bet', [
    nativeToScVal(side, { type: 'symbol' }),
    nativeToScVal(xlmToStroops(amount_xlm), { type: 'i128' }),
  ]);
}

export async function submitBetWithStages(
  market_contract_address: string,
  side: BetSide,
  amount_xlm: number,
  onStage: TxStageCallback,
): Promise<string> {
  return buildAndSubmitWithStages(market_contract_address, 'place_bet', [
    nativeToScVal(side, { type: 'symbol' }),
    nativeToScVal(xlmToStroops(amount_xlm), { type: 'i128' }),
  ], onStage);
}

export const MAX_BET_SLIP_LEGS = 10;

export interface BetSlipLeg {
  side: BetSide;
  amount_xlm: number;
}

/** Enum variant names used by the market contract's BetSide type. */
const CONTRACT_BET_SIDE_VARIANT: Record<BetSide, string> = {
  fighter_a: 'FighterA',
  fighter_b: 'FighterB',
  draw: 'Draw',
};

/** Encodes one slip leg as the contract's BetOrder struct (map entries sorted by key). */
function betOrderToScVal(leg: BetSlipLeg): xdr.ScVal {
  const field = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return xdr.ScVal.scvMap([
    field('amount', nativeToScVal(xlmToStroops(leg.amount_xlm), { type: 'i128' })),
    // No per-leg slippage floor yet; the contract's tier slippage check still applies.
    field('min_shares_out', nativeToScVal(0n, { type: 'i128' })),
    field('side', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(CONTRACT_BET_SIDE_VARIANT[leg.side])])),
  ]);
}

/**
 * Places every leg of a bet slip in one Soroban invocation (`place_bets`), so the
 * bettor signs once. The contract is all-or-nothing: if any leg fails, no bets are placed.
 */
export async function submitBetSlipWithStages(
  market_contract_address: string,
  legs: BetSlipLeg[],
  onStage: TxStageCallback,
): Promise<string> {
  const bettor = getConnectedAddress();
  if (!bettor) throw new Error('WalletNotConnected');
  if (legs.length === 0 || legs.length > MAX_BET_SLIP_LEGS) {
    throw new Error(`Bet slip must contain 1 to ${MAX_BET_SLIP_LEGS} bets`);
  }
  const token = process.env.NEXT_PUBLIC_XLM_TOKEN_ADDRESS;
  if (!token) throw new Error('NEXT_PUBLIC_XLM_TOKEN_ADDRESS not set');

  return buildAndSubmitWithStages(market_contract_address, 'place_bets', [
    new Address(bettor).toScVal(),
    xdr.ScVal.scvVec(legs.map(betOrderToScVal)),
    new Address(token).toScVal(),
  ], onStage);
}

export async function submitClaim(market_contract_address: string): Promise<string> {
  const bettor = getConnectedAddress();
  if (!bettor) throw new Error('WalletNotConnected');
  const token = process.env.NEXT_PUBLIC_XLM_TOKEN_ADDRESS;
  if (!token) throw new Error('NEXT_PUBLIC_XLM_TOKEN_ADDRESS not set');
  return buildAndSubmit(market_contract_address, 'claim_winnings', [
    new Address(bettor).toScVal(),
    new Address(token).toScVal(),
  ]);
}

/**
 * Like submitClaim but calls onStage at each phase so the UI can show granular status.
 */
export async function submitClaimWithStages(
  market_contract_address: string,
  onStage: TxStageCallback,
): Promise<string> {
  const address = getConnectedAddress();
  if (!address) throw new Error('WalletNotConnected');
  const token = process.env.NEXT_PUBLIC_XLM_TOKEN_ADDRESS;
  if (!token) throw new Error('NEXT_PUBLIC_XLM_TOKEN_ADDRESS not set');

  const server = new SorobanRpc.Server(SOROBAN_RPC_URL);
  const account = await server.getAccount(address);
  const contract = new Contract(market_contract_address);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      contract.call(
        'claim_winnings',
        new Address(address).toScVal(),
        new Address(token).toScVal(),
      ),
    )
    .setTimeout(30)
    .build();

  const preparedTx = await server.prepareTransaction(tx);
  const txXdr = preparedTx.toXDR();

  onStage('signing');
  const signedTxXdr = await signTransactionWithActiveWallet(txXdr);

  onStage('broadcasting');
  const submitRes = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE),
  );

  if (submitRes.status === 'ERROR') {
    throw new TxSubmissionError(
      `Network rejected transaction: ${submitRes.errorResult?.toString() || 'Unknown error'}`,
      submitRes.errorResult,
    );
  }

  onStage('confirming');
  let getRes = await server.getTransaction(submitRes.hash);
  for (let i = 0; i < 20 && getRes.status === 'NOT_FOUND'; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    getRes = await server.getTransaction(submitRes.hash);
  }

  if (getRes.status !== 'SUCCESS') {
    throw new TxSubmissionError(`Transaction failed with status: ${getRes.status}`, getRes);
  }

  return submitRes.hash;
}

export async function submitRefund(market_contract_address: string): Promise<string> {
  const bettor = getConnectedAddress();
  if (!bettor) throw new Error('WalletNotConnected');
  const token = process.env.NEXT_PUBLIC_XLM_TOKEN_ADDRESS;
  if (!token) throw new Error('NEXT_PUBLIC_XLM_TOKEN_ADDRESS not set');
  return buildAndSubmit(market_contract_address, 'claim_refund', [
    new Address(bettor).toScVal(),
    new Address(token).toScVal(),
  ]);
}

export interface CreateMarketParams {
  matchId: string;
  fighterA: string;
  fighterB: string;
  weightClass: string;
  venue: string;
  titleFight: boolean;
  scheduledAt: string;
  minBetXlm: number;
  maxBetXlm: number;
  feeBps: number;
  lockBeforeMinutes: number;
}

export async function createMarket(params: CreateMarketParams): Promise<string> {
  const factoryAddress = process.env.NEXT_PUBLIC_MARKET_FACTORY_ADDRESS;
  if (!factoryAddress) throw new Error('NEXT_PUBLIC_MARKET_FACTORY_ADDRESS not set');
  return buildAndSubmit(factoryAddress, 'create_market', [
    nativeToScVal(params.matchId, { type: 'string' }),
    nativeToScVal(params.fighterA, { type: 'string' }),
    nativeToScVal(params.fighterB, { type: 'string' }),
    nativeToScVal(params.weightClass, { type: 'string' }),
    nativeToScVal(params.venue, { type: 'string' }),
    nativeToScVal(params.titleFight, { type: 'bool' }),
    nativeToScVal(BigInt(new Date(params.scheduledAt).getTime()), { type: 'u64' }),
    nativeToScVal(xlmToStroops(params.minBetXlm), { type: 'i128' }),
    nativeToScVal(xlmToStroops(params.maxBetXlm), { type: 'i128' }),
    nativeToScVal(params.feeBps, { type: 'u32' }),
    nativeToScVal(params.lockBeforeMinutes, { type: 'u32' }),
  ]);
}

export async function createProposal(params: CreateProposalParams): Promise<string> {
  const govAddress = process.env.NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS;
  if (!govAddress) throw new Error('NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS not set');
  
  // The exact arguments depend on the contract, we mock the basic structure
  // 'create_proposal' might take: type_id (u32), value (scval), description (string)
  // We represent the type as an integer for the contract here
  let typeInt = 0;
  let scValue: xdr.ScVal;
  
  switch(params.type) {
    case 'fee_rate':
      typeInt = 1;
      scValue = nativeToScVal(params.value, { type: 'u32' });
      break;
    case 'add_token':
      typeInt = 2;
      scValue = nativeToScVal(params.value, { type: 'address' });
      break;
    case 'remove_token':
      typeInt = 3;
      scValue = nativeToScVal(params.value, { type: 'address' });
      break;
    case 'max_discount_rate':
      typeInt = 4;
      scValue = nativeToScVal(params.value, { type: 'u32' });
      break;
    default:
      throw new Error('Invalid proposal type');
  }

  return buildAndSubmit(govAddress, 'create_proposal', [
    nativeToScVal(typeInt, { type: 'u32' }),
    scValue,
    nativeToScVal(params.description, { type: 'string' })
  ]);
}

export async function voteProposal(proposalId: string, vote: VoteType): Promise<string> {
  const govAddress = process.env.NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS;
  if (!govAddress) throw new Error('NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS not set');
  
  // Mapping 'for'=1, 'against'=2, 'abstain'=3
  const voteInt = vote === 'for' ? 1 : vote === 'against' ? 2 : 3;

  return buildAndSubmit(govAddress, 'vote', [
    nativeToScVal(proposalId, { type: 'string' }),
    nativeToScVal(voteInt, { type: 'u32' })
  ]);
}

export async function executeProposal(proposalId: string): Promise<string> {
  const govAddress = process.env.NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS;
  if (!govAddress) throw new Error('NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS not set');

  return buildAndSubmit(govAddress, 'execute_proposal', [
    nativeToScVal(proposalId, { type: 'string' })
  ]);
}

export async function markPaid(invoiceId: string): Promise<string> {
  const contractAddress = process.env.NEXT_PUBLIC_INVOICE_CONTRACT_ADDRESS;
  if (!contractAddress) throw new Error('NEXT_PUBLIC_INVOICE_CONTRACT_ADDRESS not set');

  return buildAndSubmit(contractAddress, 'mark_paid', [
    nativeToScVal(invoiceId, { type: 'string' })
  ]);
}

// ─── Balance ──────────────────────────────────────────────────────────────────

export async function getWalletBalance(): Promise<number> {
  const address = getConnectedAddress();
  if (!address) return 0;
  try {
    const res = await fetch(`${HORIZON_URL}/accounts/${address}`);
    if (!res.ok) return 0;
    const data = await res.json();
    const native = (data.balances as any[]).find((b: any) => b.asset_type === 'native');
    return native ? parseFloat(native.balance) : 0;
  } catch {
    return 0;
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

export { xlmToStroops, stroopsToXlm } from '../utils/xlmToStroops';

export function stellarExplorerUrl(
  type: 'tx' | 'account' | 'contract',
  id: string,
): string {
  const network = NETWORK === 'mainnet' ? 'public' : 'testnet';
  return `https://stellar.expert/explorer/${network}/${type}/${id}`;
}

/**
 * Assembles a Soroban contract invocation transaction, then calls
 * simulateTransaction on the RPC to obtain the fee estimate and
 * resource footprint. Returns the prepared (simulation-enriched) XDR.
 */
export async function buildContractTransaction(
  sourceAddress: string,
  contractAddress: string,
  method: string,
  args: xdr.ScVal[],
): Promise<string> {
  const server = new SorobanRpc.Server(SOROBAN_RPC_URL);
  const account = await server.getAccount(sourceAddress);
  const contract = new Contract(contractAddress);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  // simulateTransaction fills in the resource footprint and fee estimate
  const simResult = await server.simulateTransaction(tx);
  if (SorobanRpc.Api.isSimulationError(simResult)) {
    throw new Error(`Simulation failed: ${simResult.error}`);
  }

  const preparedTx = SorobanRpc.assembleTransaction(tx, simResult).build();
  return preparedTx.toXDR();
}

/**
 * Submits a signed transaction XDR to the network and polls until
 * it reaches SUCCESS or a terminal failure state.
 * Returns the transaction hash on success.
 */
export async function submitTransaction(signedXdr: string): Promise<string> {
  const server = new SorobanRpc.Server(SOROBAN_RPC_URL);
  const tx = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);

  const sendRes = await server.sendTransaction(tx);
  if (sendRes.status === 'ERROR') {
    throw new Error(
      `Network rejected transaction: ${sendRes.errorResult?.toString() ?? 'unknown error'}`,
    );
  }

  // Poll for confirmation (max 30 s)
  let getRes = await server.getTransaction(sendRes.hash);
  for (let i = 0; i < 20 && getRes.status === 'NOT_FOUND'; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    getRes = await server.getTransaction(sendRes.hash);
  }

  if (getRes.status !== 'SUCCESS') {
    throw new Error(`Transaction failed with status: ${getRes.status}`);
  }

  return sendRes.hash;
}

/**
 * Converts a stroops value (7 decimal places) to a human-readable XLM string.
 * e.g. 12345678n → "1.2345678"
 */
export function formatTokenAmount(stroops: bigint | string, decimals = 7): string {
  const n = BigInt(stroops);
  const divisor = BigInt(10 ** decimals);
  const whole = n / divisor;
  const frac = (n % divisor).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac.length > 0 ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Truncates a Stellar address to "GABC...1234" format.
 */
export function truncateAddress(address: string, leading = 4, trailing = 4): string {
  if (address.length <= leading + trailing) return address;
  return `${address.slice(0, leading)}...${address.slice(-trailing)}`;
}

