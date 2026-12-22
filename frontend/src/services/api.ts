// ============================================================
// BANKERCHANGER — API Service
// Typed wrappers around the backend REST endpoints.
// Base URL is set from NEXT_PUBLIC_API_URL env variable.
// Contributors: implement every function marked TODO.
// ============================================================

import createClient from 'openapi-fetch';
import type {
  Bet,
  Market,
  MarketStats,
  Portfolio,
  UserStreak,
  Achievement,
  UserAchievement,
  Leaderboard,
  ReferralSummary,
  ReferralPayoutResult,
  UserNotification,
  MyLeaderboardRank,
} from '../types';
import type { paths } from '../types/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL;
if (!API_BASE) {
  throw new Error(
    'NEXT_PUBLIC_API_URL is not set. Copy frontend/.env.example to frontend/.env.local and set it, or configure it in your deployment environment.',
  );
}

// Typed client for endpoints declared in backend/openapi.yaml (types generated into ../types/api.ts).
// The fetch override resolves the global fetch per call and passes a plain URL, so request
// timeouts and retries in apiRequest still apply.
const client = createClient<paths>({
  baseUrl: API_BASE,
  fetch: (request) =>
    fetch(request.url, {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
    }),
});
export class NotFoundError extends Error {
  constructor(message = 'Not found') { super(message); this.name = 'NotFoundError'; }
}

export class NetworkError extends Error {
  constructor(message = 'Network error') { super(message); this.name = 'NetworkError'; }
}

export class TimeoutError extends Error {
  constructor(message = 'Request timeout (10s)') { super(message); this.name = 'TimeoutError'; }
}

const TIMEOUT_MS = 10000; // 10 seconds
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 500; // 500ms, 1s, 2s

type ApiOptions = {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
};

// Shape shared by openapi-fetch results and the raw-fetch fallback below.
type ApiResult = { data?: unknown; error?: unknown; response: Response };
type ApiCall = (signal: AbortSignal) => Promise<ApiResult>;

// Fetch failures and 503 responses; apiRequest retries these. Still a NetworkError to callers.
class RetryableNetworkError extends NetworkError {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function apiRequestOnce<T>(call: ApiCall, options: ApiOptions): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  try {
    const { data, error, response } = await call(controller.signal);
    if (response.status === 404) throw new NotFoundError();
    if (!response.ok) {
      const detail = error === undefined ? '' : typeof error === 'string' ? error : JSON.stringify(error);
      const message = `Unexpected response: ${response.status} ${detail}`;
      if (response.status === 503) throw new RetryableNetworkError(message);
      throw new NetworkError(message);
    }
    return data as T;
  } catch (e) {
    if ((e as Error).name === 'AbortError') {
      throw new TimeoutError();
    }
    if (e instanceof NetworkError || e instanceof NotFoundError) {
      throw e;
    }
    throw new RetryableNetworkError((e as Error).message);
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Retries up to MAX_RETRIES times with exponential backoff on fetch network
 * errors and 503 responses. 4xx and other errors are thrown immediately.
 */
async function apiRequest<T>(call: ApiCall, options: ApiOptions = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiRequestOnce<T>(call, options);
    } catch (e) {
      if (!(e instanceof RetryableNetworkError) || attempt >= MAX_RETRIES) throw e;
      await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
    }
  }
}

/**
 * Raw fetch for endpoints not yet declared in backend/openapi.yaml.
 * Prefer the typed `client` once an endpoint is in the spec.
 */
function rawCall(path: string, options: ApiOptions): ApiCall {
  return async (signal) => {
    const method = options.method ?? 'GET';
    const init: RequestInit = { method, signal };
    if (options.body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(options.body);
    }
    const response = await fetch(`${API_BASE}${path}`, init);
    if (!response.ok) {
      return { response, error: await response.text().catch(() => '') };
    }
    return { response, data: await response.json() };
  };
}

function apiFetch<T>(path: string, options: ApiOptions = {}): Promise<T> {
  return apiRequest<T>(rawCall(path, options), options);
}

export interface MarketFilters {
  status?: string;
  weight_class?: string;
  search?: string;
  /** Substring match against fighter_a or fighter_b (server-side ILIKE) */
  fighter?: string;
  sort?: 'date_asc' | 'date_desc' | 'pool_desc';
}

export interface PaginationParams {
  page?: number;
  limit?: number;
}

export interface MarketListResponse {
  markets: Market[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Calls GET /api/markets with optional filters and pagination.
 * Returns typed MarketListResponse.
 * Throws NetworkError if the request fails.
 */
export async function fetchMarkets(
  filters?: MarketFilters,
  pagination?: PaginationParams,
): Promise<MarketListResponse> {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.weight_class) params.set('weight_class', filters.weight_class);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.fighter) params.set('fighter', filters.fighter);
  if (filters?.sort) params.set('sort', filters.sort);
  if (pagination?.page) params.set('page', pagination.page.toString());
  if (pagination?.limit) params.set('limit', pagination.limit.toString());
  const qs = params.toString();
  return apiFetch<MarketListResponse>(`/api/markets${qs ? `?${qs}` : ''}`);
}

/**
 * Calls GET /api/markets/:market_id.
 * Returns the Market including live odds.
 * Throws NotFoundError on 404.
 */
export async function fetchMarketById(market_id: string): Promise<Market> {
  return apiRequest<Market>((signal) =>
    client.GET('/api/markets/{market_id}', { params: { path: { market_id } }, signal }),
  );
}

export async function fetchActivityFeedToken(): Promise<string> {
  const result = await apiFetch<{ accessToken: string }>(
    '/auth/activity-feed-token',
    { method: 'POST' },
  );
  return result.accessToken;
}

/**
 * Calls GET /api/markets/:market_id/bets.
 * Returns all bets for the market.
 */
export async function fetchBetsByMarket(market_id: string): Promise<Bet[]> {
  return apiFetch<Bet[]>(`/api/markets/${market_id}/bets`);
}

/**
 * Calls GET /api/portfolio/:address.
 * Returns the full Portfolio object.
 */
export async function fetchPortfolio(address: string): Promise<Portfolio> {
  return apiRequest<Portfolio>((signal) =>
    client.GET('/api/portfolio/{address}', { params: { path: { address } }, signal }),
  );
}

export interface BetsPage {
  bets: Bet[];
  total?: number;
  nextCursor: string | null;
  limit: number;
}

/**
 * Calls GET /api/bets/:bettor_address with cursor-based pagination.
 */
export async function fetchBetsByAddress(
  address: string,
  cursor: string | null,
  limit: number,
): Promise<BetsPage> {
  return apiRequest<BetsPage>((signal) =>
    client.GET('/api/bets/{bettor_address}', {
      params: {
        path: { bettor_address: address },
        query: { cursor: cursor ?? undefined, limit },
      },
      signal,
    }),
  );
}

/**
 * Calls GET /api/markets/:market_id/stats.
 * Returns aggregate MarketStats.
 */
export async function fetchMarketStats(market_id: string): Promise<MarketStats> {
  return apiRequest<MarketStats>((signal) =>
    client.GET('/api/markets/{market_id}/stats', { params: { path: { market_id } }, signal }),
  );
}

// ---------------------------------------------------------------------------
// Engagement — User Experience & Social
// ---------------------------------------------------------------------------

/**
 * Calls GET /api/engagement/streak/:address.
 * Returns a user's prediction streak.
 */
export async function fetchUserStreak(address: string): Promise<UserStreak> {
  return apiFetch<UserStreak>(`/api/engagement/streak/${address}`);
}

/**
 * Calls POST /api/engagement/predictions.
 * Records a prediction and returns the updated streak + earned achievements.
 */
export async function recordPrediction(address: string): Promise<{
  streak: UserStreak;
  earnedAchievements: string[];
}> {
  return apiFetch<{ streak: UserStreak; earnedAchievements: string[] }>(
    '/api/engagement/predictions',
    { method: 'POST', body: { address } },
  );
}

/**
 * Calls GET /api/engagement/achievements.
 * Returns the achievement badge catalogue.
 */
export async function fetchAchievements(): Promise<Achievement[]> {
  return apiFetch<Achievement[]>('/api/engagement/achievements');
}

/**
 * Calls GET /api/engagement/achievements/:address.
 * Returns the badges a user has earned.
 */
export async function fetchUserAchievements(address: string): Promise<UserAchievement[]> {
  return apiFetch<UserAchievement[]>(`/api/engagement/achievements/${address}`);
}

/**
 * Calls GET /api/engagement/leaderboard.
 * Returns the global engagement leaderboard.
 */
export async function fetchLeaderboard(limit = 50): Promise<Leaderboard> {
  return apiFetch<Leaderboard>(`/api/engagement/leaderboard?limit=${limit}`);
}

/**
 * Calls GET /api/engagement/referrals/:address.
 * Returns a referral summary for the address.
 */
export async function fetchReferralSummary(address: string): Promise<ReferralSummary> {
  return apiFetch<ReferralSummary>(`/api/engagement/referrals/${address}`);
}

/**
 * Calls POST /api/engagement/referrals/payout.
 * Calculates expected referral payouts for an amount.
 */
export async function calculateReferralPayout(
  address: string,
  amount: number,
): Promise<ReferralPayoutResult> {
  return apiFetch<ReferralPayoutResult>('/api/engagement/referrals/payout', {
    method: 'POST',
    body: { address, amount },
  });
}

/**
 * Calls GET /api/engagement/notifications/:address.
 * Returns the user's notifications.
 */
export async function fetchNotifications(address: string, limit = 50): Promise<UserNotification[]> {
  return apiFetch<UserNotification[]>(
    `/api/engagement/notifications/${address}?limit=${limit}`,
  );
}
/**
 * Calls GET /api/engagement/leaderboard/rank.
 * Returns the authenticated caller's leaderboard rank.
 */
export async function fetchMyLeaderboardRank(): Promise<MyLeaderboardRank> {
  return apiFetch<MyLeaderboardRank>('/api/engagement/leaderboard/rank');
}

export class APIError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'APIError';
  }
}

export interface OutcomeOdds {
  outcome: string;
  multiplier: number;
  implied_probability: number;
  pool: string;
  total_pool: string;
}

export interface MarketOdds {
  market_id: string;
  fighter_a: OutcomeOdds;
  fighter_b: OutcomeOdds;
  draw: OutcomeOdds;
  total_pool: string;
}

export interface OracleReport {
  match_id: string;
  oracle_address: string;
  outcome: string;
  timestamp: string;
  signature: string;
}

/** GET /api/oracle/reports/:match_id — oracle reports ordered by report time */
export async function fetchOracleReports(match_id: string): Promise<OracleReport[]> {
  const result = await apiRequest<{ match_id: string; reports: OracleReport[] }>((signal) =>
    client.GET('/api/oracle/reports/{match_id}', { params: { path: { match_id } }, signal }),
  );
  return result.reports.sort(
    (left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp),
  );
}

/** GET /api/markets/:market_id/odds — live parimutuel odds for a market */
export async function fetchOdds(
  market_id: string,
  outcome?: 'fighter_a' | 'fighter_b' | 'draw',
): Promise<MarketOdds | OutcomeOdds> {
  const qs = outcome ? `?outcome=${outcome}` : '';
  return apiFetch<MarketOdds | OutcomeOdds>(`/api/markets/${market_id}/odds${qs}`);
}

export interface OddsHistoryPoint {
  placed_at: string;
  /** Pool share per outcome in basis points (0–10000) when the bet was placed */
  odds_a: number;
  odds_b: number;
  odds_draw: number;
}

/** GET /api/markets/:market_id/odds-history — odds movement, one point per bet */
export async function fetchOddsHistory(market_id: string): Promise<OddsHistoryPoint[]> {
  return apiFetch<OddsHistoryPoint[]>(`/api/markets/${encodeURIComponent(market_id)}/odds-history`);
}

