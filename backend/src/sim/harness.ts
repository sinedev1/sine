/**
 * Scripted price-path harness. Feeds a recorded or synthetic price series to the paper adapter
 * and the trigger engine with a controlled clock, so the same path always fires the same
 * triggers. Trades and theses go through the real HTTP API (app.request), signed in with a
 * throwaway ed25519 keypair; nothing touches the network.
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import type { FiredTrigger, TriggerKind } from '../agent/index.js';
import type { Notifier } from '../agent/engine.js';
import type { Llm } from '../agent/llm.js';
import type { SettingsUpdate } from '../agent/settings.js';
import type { ThesisInput } from '../agent/thesis.js';
import { createApp, type App } from '../api/app.js';
import { base58Encode } from '../auth/base58.js';
import { config } from '../config.js';
import { ASSETS } from '../market/assets.js';
import type { MarketFeed, MarketPoint } from '../perps/feed.js';
import { buildServices, type Services } from '../services.js';

// ---------------------------------------------------------------- clock and feed

export class ScriptedClock {
  constructor(private ms: number) {}
  now = () => new Date(this.ms);
  advanceMinutes(min: number) {
    this.ms += min * 60_000;
  }
}

export interface FeedState {
  price: number;
  /** When set, used as-is; otherwise computed from the path's own history. */
  change24hPct?: number | null;
  dailyStdevPct: number | null;
  fundingRatePctPerHour: number | null;
  fundingPercentile: number | null;
  oiChange1hPct: number | null;
  oiChange24hPct: number | null;
}

/** A MarketFeed driven by the script. 24h change comes from the path history unless given. */
export class ScriptedFeed implements MarketFeed {
  private readonly state = new Map<string, FeedState>();
  private readonly history = new Map<string, Array<[number, number]>>();

  constructor(private readonly now: () => Date) {}

  init(symbol: string, s: FeedState, priceDayAgo = s.price) {
    this.state.set(symbol, s);
    const t = this.now().getTime();
    this.history.set(symbol, [
      [t - 24 * 3600_000, priceDayAgo],
      [t, s.price],
    ]);
  }

  set(symbol: string, patch: Partial<FeedState>) {
    const cur = this.state.get(symbol);
    if (!cur) throw new Error(`ScriptedFeed: ${symbol} not initialised`);
    const next = { ...cur, ...patch };
    if (patch.change24hPct === undefined && 'change24hPct' in cur && cur.change24hPct !== undefined && patch.price !== undefined) {
      // keep explicit mode only if the step gives it again
      delete next.change24hPct;
    }
    this.state.set(symbol, next);
    if (patch.price !== undefined) this.history.get(symbol)!.push([this.now().getTime(), patch.price]);
  }

  private priceAt(symbol: string, ms: number): number {
    const h = this.history.get(symbol)!;
    let p = h[0]![1];
    for (const [t, v] of h) {
      if (t <= ms) p = v;
      else break;
    }
    return p;
  }

  async price(symbol: string): Promise<number> {
    const s = this.state.get(symbol);
    if (!s) throw new Error(`ScriptedFeed: no price for ${symbol}`);
    return s.price;
  }

  async point(symbol: string): Promise<MarketPoint> {
    const s = this.state.get(symbol);
    if (!s) throw new Error(`ScriptedFeed: no point for ${symbol}`);
    const now = this.now();
    const dayAgo = this.priceAt(symbol, now.getTime() - 24 * 3600_000);
    return {
      symbol,
      price: s.price,
      at: now.toISOString(),
      change24hPct: s.change24hPct !== undefined ? s.change24hPct : ((s.price - dayAgo) / dayAgo) * 100,
      dailyStdevPct: s.dailyStdevPct,
      fundingRatePctPerHour: s.fundingRatePctPerHour,
      fundingSource: 'script',
      fundingPercentile: s.fundingPercentile,
      fundingPercentileSource: s.fundingPercentile === null ? null : 'script',
      oiChange1hPct: s.oiChange1hPct,
      oiChange24hPct: s.oiChange24hPct,
    };
  }
}

class RecordingNotifier implements Notifier {
  readonly sent: FiredTrigger[] = [];
  async notify(t: FiredTrigger) {
    this.sent.push(t);
  }
}

// ---------------------------------------------------------------- scenarios

export type StepAction =
  | { type: 'close'; pct?: number }
  | { type: 'close_build'; pct?: number }
  | { type: 'round_trips'; market: string; count: number };

export interface Step {
  /** Minutes after the previous step. */
  after_min: number;
  price?: number;
  change_24h_pct?: number;
  funding_pct_per_hour?: number;
  funding_percentile?: number | null;
  oi_change_1h_pct?: number | null;
  oi_change_24h_pct?: number | null;
  action?: StepAction;
}

export interface Scenario {
  name: string;
  description: string;
  market: string;
  /** ISO start time. */
  start_at: string;
  initial_price: number;
  daily_stdev_pct: number;
  settings?: SettingsUpdate;
  open?: { side: 'long' | 'short'; collateral_usd: number; leverage: number };
  thesis?: ThesisInput | ((entryPrice: number) => ThesisInput);
  steps: Step[];
  expect: {
    /** Every trigger that fires, in order. */
    fired: TriggerKind[];
    /** The ones that notify, in order. */
    notified: TriggerKind[];
    position_status?: 'open' | 'closed' | 'liquidated';
  };
}

export interface ScenarioResult {
  name: string;
  fired: FiredTrigger[];
  notified: FiredTrigger[];
  firedKinds: TriggerKind[];
  notifiedKinds: TriggerKind[];
  positionId: string | null;
  positionStatus: string | null;
  responses: Array<{ step: number; action: string; status: number; body: unknown }>;
  /** Agent feed at the end (alerts and check-ins), oldest first. */
  messages: Array<{ kind: string; type: string; body: string; generator: string; notified: boolean; evidence: Record<string, unknown> }>;
  /** Check-in fetched right before each close action, when the scenario closes. */
  checkins: unknown[];
  ok: boolean;
}

// ---------------------------------------------------------------- harness

export class Harness {
  readonly clock: ScriptedClock;
  readonly feed: ScriptedFeed;
  readonly notifier = new RecordingNotifier();
  readonly fired: FiredTrigger[] = [];
  services!: Services;
  app!: App;
  token = '';
  wallet = '';
  private key!: KeyObject;

  constructor(startAt: string) {
    this.clock = new ScriptedClock(new Date(startAt).getTime());
    this.feed = new ScriptedFeed(this.clock.now);
  }

  async init(markets: Record<string, Partial<FeedState> & { price: number }>, opts: { llm?: Llm; checkinBudgetMs?: number; chatDailyCap?: number } = {}) {
    for (const [sym, s] of Object.entries(markets)) {
      this.feed.init(sym, {
        dailyStdevPct: null,
        fundingRatePctPerHour: 0,
        fundingPercentile: null,
        oiChange1hPct: null,
        oiChange24hPct: null,
        ...s,
      });
    }
    this.services = await buildServices(
      { ...config, offline: true, pgliteDir: 'memory', perpAdapter: 'paper' },
      { feed: this.feed, now: this.clock.now, notifier: this.notifier, llm: opts.llm, checkinBudgetMs: opts.checkinBudgetMs, chatDailyCap: opts.chatDailyCap },
    );
    this.services.engine.onFired((t) => this.fired.push(t));
    this.app = createApp(this.services);
    return this;
  }

  /** Sign in with a fresh throwaway ed25519 keypair (never funded, never used on chain). */
  async signIn() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    this.key = privateKey;
    this.wallet = base58Encode(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'));
    const nonce = (await this.call('POST', '/auth/nonce', { wallet: this.wallet })).body as { nonce: string; message: string };
    const signature = base58Encode(sign(null, Buffer.from(nonce.message, 'utf8'), this.key));
    const s = await this.call('POST', '/auth/verify', { wallet: this.wallet, nonce: nonce.nonce, signature });
    if (s.status !== 200) throw new Error(`sign-in failed: ${JSON.stringify(s.body)}`);
    this.token = (s.body as { token: string }).token;
    return this;
  }

  async call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await this.app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** Build and confirm an order through the API; returns the confirm response body. */
  async trade(market: string, side: 'long' | 'short', collateral_usd: number, leverage: number) {
    const b = await this.call('POST', '/orders/build', { market, side, collateral_usd, leverage });
    if (b.status !== 200) throw new Error(`build failed: ${JSON.stringify(b.body)}`);
    const c = await this.call('POST', '/tx/confirm', { reference: b.body.reference });
    if (c.status !== 200) throw new Error(`confirm failed: ${JSON.stringify(c.body)}`);
    return c.body;
  }

  async close(positionId: string, pct = 100, confirm = true) {
    const b = await this.call('POST', `/positions/${positionId}/close/build`, { pct });
    if (b.status !== 200 || !confirm) return b;
    return this.call('POST', '/tx/confirm', { reference: b.body.reference });
  }

  /** One engine pass at the current clock, waiting for background work. */
  async tick() {
    await this.services.engine.tick();
    await this.services.engine.drain();
    await this.services.messenger.drain();
  }

  async shutdown() {
    await this.services.close();
  }
}

export async function runScenario(s: Scenario, opts: { llm?: Llm } = {}): Promise<ScenarioResult> {
  const markets: Record<string, Partial<FeedState> & { price: number }> = {};
  for (const a of ASSETS) markets[a.symbol] = { price: a.symbol === s.market ? s.initial_price : 1000, dailyStdevPct: s.daily_stdev_pct };
  const h = await new Harness(s.start_at).init(markets, { llm: opts.llm });
  const responses: ScenarioResult['responses'] = [];
  const checkins: unknown[] = [];
  try {
    await h.signIn();
    if (s.settings) {
      const r = await h.call('PUT', '/settings', s.settings);
      if (r.status !== 200) throw new Error(`settings failed: ${JSON.stringify(r.body)}`);
    }
    let positionId: string | null = null;
    if (s.open) {
      const r = await h.trade(s.market, s.open.side, s.open.collateral_usd, s.open.leverage);
      positionId = r.position_id;
      if (s.thesis) {
        const input = typeof s.thesis === 'function' ? s.thesis(r.fill_price) : s.thesis;
        const t = await h.call('PUT', `/positions/${positionId}/thesis`, input);
        if (t.status !== 200) throw new Error(`thesis failed: ${JSON.stringify(t.body)}`);
      }
      await h.services.engine.drain();
    }
    await h.tick();
    for (const [i, st] of s.steps.entries()) {
      h.clock.advanceMinutes(st.after_min);
      const patch: Partial<FeedState> = {};
      if (st.price !== undefined) patch.price = st.price;
      if (st.change_24h_pct !== undefined) patch.change24hPct = st.change_24h_pct;
      if (st.funding_pct_per_hour !== undefined) patch.fundingRatePctPerHour = st.funding_pct_per_hour;
      if (st.funding_percentile !== undefined) patch.fundingPercentile = st.funding_percentile;
      if (st.oi_change_1h_pct !== undefined) patch.oiChange1hPct = st.oi_change_1h_pct;
      if (st.oi_change_24h_pct !== undefined) patch.oiChange24hPct = st.oi_change_24h_pct;
      h.feed.set(s.market, patch);
      if (st.action?.type === 'close' || st.action?.type === 'close_build') {
        checkins.push((await h.call('GET', `/positions/${positionId}/close/checkin`)).body);
        const r = await h.close(positionId!, st.action.pct ?? 100, st.action.type === 'close');
        responses.push({ step: i, action: st.action.type, status: r.status, body: r.body });
      } else if (st.action?.type === 'round_trips') {
        for (let k = 0; k < st.action.count; k++) {
          const o = await h.trade(st.action.market, 'long', 50, 2);
          await h.close(o.position_id);
        }
        responses.push({ step: i, action: 'round_trips', status: 200, body: null });
      }
      await h.services.engine.drain();
      await h.tick();
    }
    let status: string | null = null;
    if (positionId) status = (await h.call('GET', `/positions/${positionId}`)).body.status;
    const firedKinds = h.fired.map((t) => t.kind);
    const notifiedKinds = h.notifier.sent.map((t) => t.kind);
    const ok =
      JSON.stringify(firedKinds) === JSON.stringify(s.expect.fired) &&
      JSON.stringify(notifiedKinds) === JSON.stringify(s.expect.notified) &&
      (s.expect.position_status === undefined || s.expect.position_status === status);
    await h.services.messenger.drain();
    await h.services.checkins.drain();
    const messages = ((await h.call('GET', '/agent/feed?include_dismissed=true&limit=200')).body.messages as ScenarioResult['messages']).reverse();
    return { name: s.name, fired: [...h.fired], notified: [...h.notifier.sent], firedKinds, notifiedKinds, positionId, positionStatus: status, responses, messages, checkins, ok };
  } finally {
    await h.shutdown();
  }
}
