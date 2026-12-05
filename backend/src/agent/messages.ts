/**
 * Agent messages. When a trigger fires, the messenger writes a two-to-four-sentence alert and
 * stores it in agent_messages with the evidence it relied on (the trigger's data snapshot, every
 * tool call and result, which path wrote it, model and tokens).
 *
 * Cost and safety:
 * - It runs in the background, after the trigger is stored; it never touches a trade.
 * - The LLM (small fast model) is used only for triggers that notify; others get the template.
 *   A per-user daily cap keeps a noisy market from spending the budget.
 * - LLM text must pass the advice guard and the shape check, otherwise the template is used.
 * - normal_move is log only (no message); close_in_drawdown is answered by the check-in endpoint.
 */
import type { Db } from '../db/index.js';
import { iso } from '../db/index.js';
import type { FiredTrigger, TriggerKind } from './index.js';
import { checkAdvice, checkAlertShape, mentionsPnl } from './guard.js';
import type { Llm, LlmResult } from './llm.js';
import { loadSettings } from './settings.js';
import { alertTemplate, ALERT_TITLES } from './templates.js';
import { loadThesis } from './thesis.js';
import { historyStats, TOOL_DEFS, ToolSession, type ToolDeps } from './tools.js';

export const ALERT_SYSTEM = `You are sine's market agent. You write one short alert for a perp trader about something that just happened to one of their positions. The trader makes every decision; you only inform. sine is built on trading psychology: it helps traders stay consistent with their own plan.

Rules:
- One or two short sentences of plain text, 200 characters at most. No greeting, no markdown, no emoji, no headings.
- First what happened. Then, only if it adds something, how it sits against the trader's own plan (their nearest line, or a few of their words in double quotes).
- At most two numbers. Leave out everything the trader does not need to act on their own plan.
- Use sine's words, never the trading terms: "plan" (not thesis), "a line you set" (not invalidation condition), plain "long", "short", "liquidation price", "funding" and "leverage". Never write "standard deviation", "percentile", "volatility" or "mark".
- Every number must come from the facts given or from a tool result. Never use outside knowledge of prices, events or news.
- Information only, never advice: do not tell the trader to buy, sell, close, hold, add, reduce or wait; never write "should", "consider", "recommend" or "suggest"; make no prediction about where price goes next.
- No profit or loss figures at all, in dollars or as a percent of collateral (the trader may have hidden them). Use moves in price and the distance to the liquidation price.
- Calm, specific, brief. Not preachy, not alarmed.`;

/** Kinds that get a written alert. */
export const ALERT_KINDS: TriggerKind[] = ['invalidation_hit', 'liq_distance', 'funding_extreme', 'oi_shift', 'horizon_reached', 'abnormal_move', 'overtrading', 'liquidated'];

export interface MessengerOptions {
  now: () => Date;
  logger?: (m: string) => void;
  /** LLM alerts per user per day before falling back to templates. */
  llmAlertsPerUserPerDay?: number;
  alertTimeoutMs?: number;
}

export interface FeedMessage {
  id: string;
  kind: string;
  type: 'alert' | 'checkin';
  title: string;
  severity: string | null;
  position_id: string | null;
  trigger_id: string | null;
  body: string;
  generator: 'llm' | 'template';
  model: string | null;
  notified: boolean;
  notify_reason: string | null;
  created_at: string;
  delivered_at: string | null;
  dismissed_at: string | null;
  user_action: string | null;
  card: Record<string, unknown> | null;
  evidence: Record<string, unknown>;
}

export function messageDto(r: Record<string, unknown>): FeedMessage {
  const kind = String(r.kind);
  return {
    id: String(r.id),
    kind,
    type: kind === 'close_checkin' ? 'checkin' : 'alert',
    title: ALERT_TITLES[kind] ?? kind.replace(/_/g, ' '),
    severity: (r.severity as string | null) ?? null,
    position_id: (r.position_id as string | null) ?? null,
    trigger_id: (r.trigger_id as string | null) ?? null,
    body: String(r.body),
    generator: (r.generator as 'llm' | 'template') ?? 'template',
    model: (r.model as string | null) ?? null,
    notified: Boolean(r.notified),
    notify_reason: (r.notify_reason as string | null) ?? null,
    created_at: iso(r.created_at)!,
    delivered_at: iso(r.delivered_at),
    dismissed_at: iso(r.dismissed_at),
    user_action: (r.user_action as string | null) ?? null,
    card: (r.card as Record<string, unknown> | null) ?? null,
    evidence: (r.evidence as Record<string, unknown>) ?? {},
  };
}

export class AgentMessenger {
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private readonly log: (m: string) => void;
  private readonly cap: number;
  private readonly timeoutMs: number;

  constructor(
    private readonly deps: ToolDeps & { db: Db },
    private readonly llm: Llm,
    private readonly opts: MessengerOptions,
  ) {
    this.log = opts.logger ?? (() => {});
    this.cap = opts.llmAlertsPerUserPerDay ?? 10;
    this.timeoutMs = opts.alertTimeoutMs ?? 15_000;
  }

  /** Called for every fired trigger (engine.onFired). Queues the alert in the background. */
  onFired(t: FiredTrigger) {
    if (!ALERT_KINDS.includes(t.kind)) return;
    this.pending++;
    this.queue = this.queue
      .then(() => this.writeAlert(t))
      .then(
        () => {},
        (err) => this.log(`agent: alert for ${t.kind} failed: ${(err as Error).message}`),
      )
      .finally(() => {
        this.pending--;
      });
  }

  async drain() {
    while (this.pending > 0) await this.queue;
  }

  private async llmAlertsToday(userId: string): Promise<number> {
    const since = new Date(this.opts.now().getTime() - 86400_000).toISOString();
    const { rows } = await this.deps.db
      .asUser(userId)
      .query<{ n: unknown }>(`select count(*) as n from agent_messages where user_id = $1 and generator = 'llm' and kind <> 'close_checkin' and created_at >= $2`, [
        userId,
        since,
      ]);
    return Number(rows[0]?.n ?? 0);
  }

  /** Write and store the alert for one fired trigger. Returns the stored message. */
  async writeAlert(t: FiredTrigger): Promise<FeedMessage> {
    const db = this.deps.db.asUser(t.userId);
    const settings = await loadSettings(db, t.userId);
    const session = new ToolSession(this.deps, t.userId);
    const snap = t.dataSnapshot as Record<string, any>;
    const market: string | undefined = snap.position?.market ?? snap.market?.symbol;

    // Facts gathered up front through the same tools the model has, so they are evidence too.
    const thesis = t.positionId ? await loadThesis(db, t.positionId) : null;
    if (t.positionId) await session.run('get_thesis', { position_id: t.positionId });
    let frequencySentence: string | null = null;
    if (market && (t.kind === 'abnormal_move' || t.kind === 'liq_distance')) {
      const move = t.kind === 'abnormal_move' ? snap.market?.change_24h_pct : snap.position?.liq_distance_pct != null ? -(snap.position.side === 'short' ? -1 : 1) * snap.position.liq_distance_pct : null;
      if (typeof move === 'number') {
        const h = (await session.run('get_history_stats', { market, move_pct: Number(move.toFixed(2)) })) as Awaited<ReturnType<typeof historyStats>>;
        frequencySentence = h?.frequency?.sentence ?? null;
      }
    }
    const template = alertTemplate({
      kind: t.kind,
      snapshot: snap,
      thesis: thesis ? { reasoning: thesis.reasoning, horizon_ends_at: thesis.horizon_ends_at, invalidations: thesis.invalidations } : null,
      frequencySentence,
    });

    let body = template;
    let generator: 'llm' | 'template' = 'template';
    let llmResult: LlmResult | null = null;
    let fallbackReason: string | null = this.llm.mode === 'off' ? 'llm_off' : null;
    const userWords = thesis ? [thesis.reasoning] : [];
    if (this.llm.mode !== 'off') {
      if (!t.notify) fallbackReason = 'not_notifying';
      else if ((await this.llmAlertsToday(t.userId)) >= this.cap) fallbackReason = 'daily_llm_cap';
      else {
        llmResult = await this.llm.complete({
          purpose: 'alert',
          tier: 'fast',
          system: ALERT_SYSTEM,
          user: alertPrompt(t, snap, session, template),
          tools: TOOL_DEFS,
          runTool: (name, input) => session.run(name, input),
          maxTokens: 700,
          timeoutMs: this.timeoutMs,
          fixtureKey: `alert:${t.kind}`,
          userId: t.userId,
        });
        if (!llmResult) fallbackReason = 'llm_unavailable';
        else {
          const g = checkAdvice(llmResult.text, userWords);
          if (!g.ok) fallbackReason = `guard:${g.violations.map((v) => v.rule).join(',')}`;
          else if (!checkAlertShape(llmResult.text)) fallbackReason = 'shape';
          else if (mentionsPnl(llmResult.text)) fallbackReason = 'pnl_figure';
          else {
            body = llmResult.text;
            generator = 'llm';
            fallbackReason = null;
          }
        }
      }
    }

    const now = this.opts.now().toISOString();
    const evidence = {
      trigger: { id: t.id, kind: t.kind, severity: t.severity, fired_at: t.firedAt, notify: t.notify, notify_reason: t.notifyReason, data_snapshot: snap },
      tool_calls: session.calls,
      generator,
      fallback_reason: fallbackReason,
      template_body: generator === 'llm' ? template : undefined,
      llm: llmResult ? { model: llmResult.model, source: llmResult.source, usage: llmResult.usage, latency_ms: llmResult.latency_ms, rejected_text: generator === 'llm' ? undefined : llmResult.text } : null,
      settings: { notify_level: settings.notify_level, quiet_hours: settings.quiet_hours, hide_pnl: settings.hide_pnl },
    };
    const { rows } = await db.query<Record<string, unknown>>(
      `insert into agent_messages (user_id, position_id, trigger_id, kind, body, evidence, created_at, updated_at, delivered_at, generator, model, severity, notified, notify_reason)
       values ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11, $12, $13) returning *`,
      [
        t.userId,
        t.positionId,
        t.id,
        t.kind,
        body,
        JSON.stringify(evidence),
        now,
        t.notify ? now : null,
        generator,
        llmResult && generator === 'llm' ? llmResult.model : null,
        t.severity,
        t.notify,
        t.notifyReason,
      ],
    );
    this.log(`agent: ${generator} alert for ${t.kind}${fallbackReason ? ` (template: ${fallbackReason})` : ''}`);
    return messageDto(rows[0]!);
  }

  async feed(userId: string, opts: { limit: number; includeDismissed: boolean; positionId?: string }): Promise<FeedMessage[]> {
    const params: unknown[] = [userId, opts.limit];
    let where = 'm.user_id = $1';
    if (!opts.includeDismissed) where += ' and m.dismissed_at is null';
    if (opts.positionId) {
      params.push(opts.positionId);
      where += ` and (m.position_id::text = $${params.length} or p.external_id = $${params.length})`;
    }
    // Alerts on a live venue position carry the venue id (phoenix:0:SOL), the id the app knows.
    const { rows } = await this.deps.db
      .asUser(userId)
      .query<Record<string, unknown>>(
        `select m.*, coalesce(p.external_id, m.position_id::text) as position_id
         from agent_messages m left join positions p on p.id = m.position_id
         where ${where} order by m.created_at desc, m.id limit $2`,
        params,
      );
    return rows.map(messageDto);
  }

  async dismiss(userId: string, id: string, action: 'dismissed' | 'read' | 'acted' = 'dismissed'): Promise<FeedMessage | null> {
    const now = this.opts.now().toISOString();
    const { rows } = await this.deps.db
      .asUser(userId)
      .query<Record<string, unknown>>(
        `update agent_messages set user_action = $3, dismissed_at = case when $3 = 'dismissed' then coalesce(dismissed_at, $4::timestamptz) else dismissed_at end, updated_at = $4
         where id = $1 and user_id = $2 returning *`,
        [id, userId, action, now],
      );
    return rows[0] ? messageDto(rows[0]) : null;
  }
}

function alertPrompt(t: FiredTrigger, snap: Record<string, any>, session: ToolSession, template: string): string {
  const facts = {
    trigger: { kind: t.kind, severity: t.severity, fired_at: t.firedAt },
    position: snap.position ?? null,
    market: snap.market ?? null,
    details: Object.fromEntries(Object.entries(snap).filter(([k]) => !['position', 'market'].includes(k))),
    tool_results_already_fetched: session.calls.map((c) => ({ tool: c.tool, input: c.input, output: c.output })),
  };
  return [
    `A trigger fired for one of the trader's positions: ${t.kind} (${t.severity} severity).`,
    'Facts (JSON):',
    JSON.stringify(facts),
    '',
    'A plain factual draft built from the same data, for reference (you may rewrite it):',
    template,
    '',
    'Write the alert now: two to four sentences, information only.',
  ].join('\n');
}
