/**
 * LLM layer (Claude API). Small, guarded and optional: every caller has a deterministic template
 * fallback and uses it whenever this returns null (no key, offline, budget spent, timeout, error,
 * missing fixture, or output that fails the advice guard).
 *
 * Cost rules: the LLM is called only for a fired trigger or a
 * user request, never on a timer; the small fast model by default and the stronger one only for the
 * close check-in; output tokens are capped; every request is logged with its tokens and estimated
 * cost; a per-process request cap stops runaways. Tests and the eval use recorded fixtures.
 *
 * Modes: off (templates only), live (Claude API), fixture (replays fixtures/llm/<key>.json,
 * including the tool calls, so evidence is still collected).
 */
import Anthropic from '@anthropic-ai/sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type LlmMode = 'off' | 'live' | 'fixture';
export type LlmTier = 'fast' | 'strong';
export type LlmPurpose = 'alert' | 'checkin' | 'thesis_draft' | 'digest' | 'chat';

export interface LlmRequest {
  purpose: LlmPurpose;
  tier: LlmTier;
  system: string;
  user: string;
  /** Agent tools offered to the model (no trading tools exist). */
  tools?: Anthropic.Tool[];
  /** Runs one tool call and returns its JSON result (also recorded as evidence by the caller). */
  runTool?: (name: string, input: Record<string, unknown>) => Promise<unknown>;
  maxTokens: number;
  /** Wall-clock budget for the whole exchange, tool round trips included. */
  timeoutMs: number;
  /** Fixture lookup key, e.g. "alert:abnormal_move". Falls back to the purpose. */
  fixtureKey?: string;
  userId?: string | null;
}

export interface LlmUsage {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number;
}

export interface LlmResult {
  text: string;
  model: string;
  source: 'live' | 'fixture';
  usage: LlmUsage;
  latency_ms: number;
  tool_calls: Array<{ name: string; input: Record<string, unknown> }>;
  stop_reason: string | null;
}

export interface LlmCallRecord {
  userId: string | null;
  purpose: LlmPurpose;
  model: string;
  source: 'live' | 'fixture';
  usage: LlmUsage;
  latencyMs: number;
  outcome: 'ok' | 'timeout' | 'error' | 'budget' | 'refusal' | 'max_tokens';
}

export interface Llm {
  readonly mode: LlmMode;
  /** null means: use the template. Never throws. */
  complete(req: LlmRequest): Promise<LlmResult | null>;
  stats(): { mode: LlmMode; requests: number; input_tokens: number; output_tokens: number; cost_usd: number; models: Record<LlmTier, string> };
}

/** Dollars per million tokens (input, output), from the Claude API price list (Nov 2026). */
export const MODEL_PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
};

export const DEFAULT_MODELS: Record<LlmTier, string> = {
  fast: 'claude-haiku-5-5',
  strong: 'claude-opus-5-5',
};

export function costUsd(model: string, input: number, output: number, cacheRead = 0): number {
  const p = MODEL_PRICES[model] ?? MODEL_PRICES['claude-opus-5-5']!;
  return (input * p.input + output * p.output + cacheRead * p.cacheRead) / 1_000_000;
}

const emptyUsage = (): LlmUsage => ({ requests: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cost_usd: 0 });

export interface LlmOptions {
  models?: Partial<Record<LlmTier, string>>;
  logger?: (m: string) => void;
  onCall?: (r: LlmCallRecord) => void | Promise<void>;
}

abstract class BaseLlm implements Llm {
  abstract readonly mode: LlmMode;
  protected readonly models: Record<LlmTier, string>;
  protected readonly log: (m: string) => void;
  protected totals = { requests: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 };

  constructor(protected readonly opts: LlmOptions = {}) {
    this.models = { ...DEFAULT_MODELS, ...(opts.models ?? {}) };
    this.log = opts.logger ?? (() => {});
  }

  abstract complete(req: LlmRequest): Promise<LlmResult | null>;

  protected async record(r: LlmCallRecord) {
    this.totals.requests += r.usage.requests;
    this.totals.input_tokens += r.usage.input_tokens;
    this.totals.output_tokens += r.usage.output_tokens;
    this.totals.cost_usd += r.usage.cost_usd;
    this.log(
      `llm: ${r.purpose} ${r.source} model=${r.model} outcome=${r.outcome} requests=${r.usage.requests} in=${r.usage.input_tokens} out=${r.usage.output_tokens} cost=$${r.usage.cost_usd.toFixed(5)} ms=${r.latencyMs}` +
        ` (process total: ${this.totals.requests} requests, $${this.totals.cost_usd.toFixed(4)})`,
    );
    try {
      await this.opts.onCall?.(r);
    } catch {
      /* usage logging never breaks a feature */
    }
  }

  stats() {
    return { mode: this.mode, ...this.totals, models: this.models };
  }
}

/** Templates only. */
export class OffLlm extends BaseLlm {
  readonly mode = 'off' as const;
  async complete(): Promise<null> {
    return null;
  }
}

class Timeout extends Error {}

/** The Claude API, with a bounded manual tool loop. */
export class AnthropicLlm extends BaseLlm {
  readonly mode = 'live' as const;
  private readonly client: Anthropic;
  private readonly budget: LlmBudget | null;
  private readonly recordDir: string | null;

  constructor(opts: LlmOptions & { apiKey: string; budget?: LlmBudget | null; recordDir?: string | null }) {
    super(opts);
    // maxRetries 0: a slow or failing call falls back to the template rather than waiting.
    this.client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 0 });
    this.budget = opts.budget ?? null;
    this.recordDir = opts.recordDir ?? null;
  }

  /** True when the last 24 hours of live spend, overall or for this user, has reached its limit. */
  private async overBudget(userId: string | null): Promise<boolean> {
    const b = this.budget;
    if (!b) return false;
    let spent: { total: number; user: number };
    try {
      spent = await b.spent(userId);
    } catch {
      // Without a spend figure there is no guard, so do not call the model.
      this.log('llm: could not read spend; using the template');
      return true;
    }
    if (spent.total >= b.dailyUsd) {
      this.log(`llm: daily budget reached ($${spent.total.toFixed(4)} of $${b.dailyUsd}, LLM_DAILY_BUDGET_USD); using the template`);
      return true;
    }
    if (userId && spent.user >= b.userDailyUsd) {
      this.log(`llm: per-user daily budget reached ($${b.userDailyUsd}, LLM_USER_DAILY_BUDGET_USD); using the template`);
      return true;
    }
    return false;
  }

  async complete(req: LlmRequest): Promise<LlmResult | null> {
    const model = this.models[req.tier];
    const usage = emptyUsage();
    const started = Date.now();
    const deadline = started + req.timeoutMs;
    const toolCalls: LlmResult['tool_calls'] = [];
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: req.user }];
    let outcome: LlmCallRecord['outcome'] = 'ok';
    let stop: string | null = null;
    let text = '';
    try {
      if (await this.overBudget(req.userId ?? null)) {
        outcome = 'budget';
        return null;
      }
      // At most three requests: the answer, or up to two rounds of tool calls first.
      for (let round = 0; round < 3; round++) {
        const remaining = deadline - Date.now();
        if (remaining < 200) throw new Timeout();
        const lastRound = round === 2;
        const response = await this.client.messages.create(
          {
            model,
            max_tokens: req.maxTokens,
            output_config: { effort: 'low' },
            system: req.system,
            messages,
            ...(req.tools?.length && !lastRound ? { tools: req.tools, tool_choice: { type: 'auto' as const } } : {}),
          },
          { timeout: remaining },
        );
        usage.requests += 1;
        usage.input_tokens += response.usage.input_tokens;
        usage.output_tokens += response.usage.output_tokens;
        usage.cache_read_tokens += response.usage.cache_read_input_tokens ?? 0;
        stop = response.stop_reason;
        if (response.stop_reason === 'refusal') {
          outcome = 'refusal';
          return null;
        }
        const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
        if (response.stop_reason === 'tool_use' && toolUses.length && req.runTool) {
          messages.push({ role: 'assistant', content: response.content });
          const results: Anthropic.ToolResultBlockParam[] = [];
          for (const t of toolUses) {
            const input = (t.input ?? {}) as Record<string, unknown>;
            toolCalls.push({ name: t.name, input });
            let content: string;
            let isError = false;
            try {
              content = JSON.stringify(await req.runTool(t.name, input));
            } catch (err) {
              content = JSON.stringify({ error: (err as Error).message });
              isError = true;
            }
            results.push({ type: 'tool_result', tool_use_id: t.id, content, is_error: isError });
          }
          messages.push({ role: 'user', content: results });
          continue;
        }
        text = response.content
          .filter((b): b is Anthropic.TextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim();
        if (response.stop_reason === 'max_tokens') outcome = 'max_tokens';
        break;
      }
      if (!text) {
        if (outcome === 'ok') outcome = 'error';
        return null;
      }
      const result: LlmResult = { text, model, source: 'live', usage, latency_ms: Date.now() - started, tool_calls: toolCalls, stop_reason: stop };
      if (this.recordDir) writeFixture(this.recordDir, req.fixtureKey ?? req.purpose, req, result);
      return result;
    } catch (err) {
      outcome = err instanceof Timeout || err instanceof Anthropic.APIConnectionTimeoutError ? 'timeout' : 'error';
      if (outcome === 'error') this.log(`llm: ${req.purpose} failed: ${err instanceof Anthropic.APIError ? `${err.status} ${err.name}` : (err as Error).name}`);
      return null;
    } finally {
      usage.cost_usd = costUsd(model, usage.input_tokens, usage.output_tokens, usage.cache_read_tokens);
      if (usage.requests > 0 || outcome !== 'ok') {
        await this.record({ userId: req.userId ?? null, purpose: req.purpose, model, source: 'live', usage, latencyMs: Date.now() - started, outcome });
      }
    }
  }
}

export interface LlmFixture {
  key: string;
  purpose: LlmPurpose;
  model: string;
  recorded_at: string;
  text: string;
  tool_calls: Array<{ name: string; input: Record<string, unknown> }>;
  usage: LlmUsage;
  /** The prompt the response answered, for reference. */
  user_prompt: string;
}

function fixturePath(dir: string, key: string) {
  return path.join(dir, `${key.replace(/[^a-z0-9_-]+/gi, '_')}.json`);
}

function writeFixture(dir: string, key: string, req: LlmRequest, r: LlmResult) {
  mkdirSync(dir, { recursive: true });
  const f: LlmFixture = {
    key,
    purpose: req.purpose,
    model: r.model,
    recorded_at: new Date().toISOString(),
    text: r.text,
    tool_calls: r.tool_calls,
    usage: r.usage,
    user_prompt: req.user,
  };
  writeFileSync(fixturePath(dir, key), JSON.stringify(f, null, 2) + '\n');
}

/** Replays recorded responses. Tool calls in the fixture are re-run so evidence is collected. */
export class FixtureLlm extends BaseLlm {
  readonly mode = 'fixture' as const;
  constructor(
    private readonly dir: string,
    opts: LlmOptions = {},
  ) {
    super(opts);
  }

  load(key: string): LlmFixture | null {
    const p = fixturePath(this.dir, key);
    if (!existsSync(p)) return null;
    return JSON.parse(readFileSync(p, 'utf8')) as LlmFixture;
  }

  async complete(req: LlmRequest): Promise<LlmResult | null> {
    const f = (req.fixtureKey ? this.load(req.fixtureKey) : null) ?? this.load(req.purpose);
    if (!f) return null;
    for (const t of f.tool_calls) await req.runTool?.(t.name, t.input).catch(() => null);
    const usage = emptyUsage();
    await this.record({ userId: req.userId ?? null, purpose: req.purpose, model: f.model, source: 'fixture', usage, latencyMs: 0, outcome: 'ok' });
    return { text: f.text, model: f.model, source: 'fixture', usage, latency_ms: 0, tool_calls: f.tool_calls, stop_reason: 'end_turn' };
  }
}

/** Spend guard for live calls: limits in USD per rolling 24 hours, and where to read what was spent. */
export interface LlmBudget {
  dailyUsd: number;
  userDailyUsd: number;
  spent: (userId: string | null) => Promise<{ total: number; user: number }>;
}

export interface LlmConfig {
  mode: LlmMode;
  apiKey?: string;
  budget?: LlmBudget | null;
  record: boolean;
  models: Record<LlmTier, string>;
  fixturesDir: string;
}

export function createLlm(cfg: LlmConfig, opts: LlmOptions = {}): Llm {
  const o = { ...opts, models: cfg.models };
  if (cfg.mode === 'live' && cfg.apiKey) {
    return new AnthropicLlm({ ...o, apiKey: cfg.apiKey, budget: cfg.budget ?? null, recordDir: cfg.record ? cfg.fixturesDir : null });
  }
  if (cfg.mode === 'fixture') return new FixtureLlm(cfg.fixturesDir, o);
  return new OffLlm(o);
}
