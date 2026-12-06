/**
 * The trade record: every closed position, practice or live, with its result and how sure that
 * result is, the playbooks a trader tags trades with, and the debrief of one closed position.
 * No model call anywhere here: every figure is computed in code and every sentence is a template.
 *
 * Practice results are exact (simulated fills). Live (Phoenix) results come from the venue's own
 * position history, which gives realized P&L, fees and funding per position, so a live trade is
 * exact once that history is imported. Until then (or when the venue cannot be read) sine keeps the
 * estimate it recorded when it saw the position close (agent/venue.ts). Read and record only: the
 * backend never signs or sends anything.
 */
import type { Db } from '../db/index.js';
import { iso, nn } from '../db/index.js';
import { ALERT_TITLES } from '../agent/templates.js';
import { effectiveLevel } from '../agent/portfolio.js';
import { loadSettings } from '../agent/settings.js';
import { loadThesis, saveThesis, type Thesis } from '../agent/thesis.js';
import { closeReason } from './close-reason.js';
import { VENUE_ADAPTER } from '../agent/venue.js';
import type { PhoenixPage, PhoenixPositionEvent, PhoenixPositionSummary } from '../perps/phoenix/types.js';
import { OrderRejectedError, type Side } from '../perps/types.js';
import { fillEvents, processItems, sortEvents, whatHappened, type DebriefEvent, type PlanFacts, type ProcessItem, type StoredEvent } from './debrief.js';
import {
  fromVenueEvents,
  fromVenueSummary,
  heldLabel,
  matchVenue,
  MATCH_SLACK_MS,
  netOf,
  parseVenueId,
  usd,
  resultOf,
  type ResultQuality,
  type RowForMatch,
  type VenueRecord,
} from './math.js';
import { planFromPlaybook, PlaybookInputSchema, RESULTS_NOTE, tallyResults, type Playbook, type PlaybookCondition, type PlaybookInput, type ResultRow } from './playbooks.js';

/** The venue reads the record needs (PhoenixClient implements it). */
export interface VenueHistory {
  positionHistory(authority: string, opts?: { status?: 'open' | 'closed'; cursor?: string; limit?: number }): Promise<PhoenixPage<PhoenixPositionSummary>>;
  positionEvents(authority: string, positionId: string): Promise<PhoenixPositionEvent[]>;
}

export interface RecordDeps {
  db: Db;
  now: () => Date;
  /** Read-only venue history; absent = live trades keep sine's own estimates. */
  venue?: VenueHistory;
  /** True when the server trades on the venue (every signed-in user's history is read). */
  live?: boolean;
  logger?: (m: string) => void;
}

export interface TradeRecord {
  /** positions row uuid (debrief, playbook tagging). */
  id: string;
  /** phoenix:<subaccount>:<symbol> for live trades; null for practice. */
  venue_id: string | null;
  account: 'practice' | 'live';
  market: string;
  side: Side;
  status: 'closed' | 'liquidated';
  liquidated: boolean;
  opened_at: string;
  closed_at: string;
  held_ms: number;
  size: number;
  entry_price: number;
  exit_price: number | null;
  /** Leverage when last seen open; null when unknown (imported live trades: cross margin). */
  leverage: number | null;
  max_leverage: number | null;
  margin_usd: number | null;
  gross_usd: number | null;
  fees_usd: number | null;
  funding_usd: number | null;
  net_usd: number | null;
  /** Best known result: net when fees and funding are known, else the gross estimate. */
  realized_pnl_usd: number | null;
  result_quality: ResultQuality;
  had_plan: boolean;
  playbook_id: string | null;
  /** sine: closed through sine; outside: closed elsewhere (another app, liquidation); null: not known. */
  closed_via: 'sine' | 'outside' | null;
  close_note: string | null;
}

const RECONCILE_EVERY_MS = 60_000;
/** Imported history reaches back this far at sign-in. */
export const BACKFILL_DAYS = 90;
/** Venue event reads per reconcile run (the venue allows about two requests a second). */
const EVENT_READS_PER_RUN = 4;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function toRecord(r: Record<string, unknown>): TradeRecord {
  const quality = ((r.result_quality as ResultQuality | null) ?? (r.adapter === 'paper' ? 'exact' : 'unknown')) as ResultQuality;
  const gross = nn(r.realized_pnl);
  // Fees and funding are only known with an exact result (paper fills, or the venue's history).
  const fees = quality === 'exact' ? (nn(r.fees_paid) ?? 0) : null;
  const funding = quality === 'exact' ? (nn(r.funding_settled) ?? 0) : null;
  const net = quality === 'exact' ? netOf(gross, fees, funding) : null;
  const opened = iso(r.opened_at)!;
  const closed = iso(r.closed_at) ?? opened;
  const lev = nn(r.leverage);
  return {
    id: String(r.id),
    venue_id: r.adapter === VENUE_ADAPTER ? ((r.external_id as string | null) ?? null) : null,
    account: r.adapter === 'paper' ? 'practice' : 'live',
    market: String(r.market),
    side: r.side as Side,
    status: r.status === 'liquidated' ? 'liquidated' : 'closed',
    liquidated: r.status === 'liquidated' || r.close_reason === 'liquidation',
    opened_at: opened,
    closed_at: closed,
    held_ms: Math.max(0, new Date(closed).getTime() - new Date(opened).getTime()),
    size: Number(r.size),
    entry_price: Number(r.entry_price),
    exit_price: nn(r.close_price),
    leverage: fin(lev) && lev > 0 ? lev : null,
    max_leverage: fin(nn(r.max_leverage)) && nn(r.max_leverage)! > 0 ? nn(r.max_leverage) : null,
    margin_usd: nn(r.collateral),
    gross_usd: quality === 'unknown' || gross === null ? null : usd(gross),
    fees_usd: fees === null ? null : usd(fees),
    funding_usd: funding === null ? null : usd(funding),
    net_usd: net,
    realized_pnl_usd: resultOf({ gross_usd: gross, fees_usd: fees, funding_usd: funding, net_usd: net, quality }),
    result_quality: quality,
    had_plan: Boolean(r.had_plan),
    playbook_id: (r.playbook_id as string | null) ?? null,
    closed_via: (r.closed_via as TradeRecord['closed_via']) ?? null,
    close_note: (r.close_note as string | null) ?? null,
  };
}

const RECORD_SELECT = `select p.*, exists (select 1 from theses t where t.position_id = p.id) as had_plan from positions p`;

function playbookDto(r: Record<string, unknown>): Playbook {
  return {
    id: String(r.id),
    name: String(r.name),
    entry: String(r.entry ?? ''),
    wrong_if: (r.wrong_if as PlaybookCondition[]) ?? [],
    hold_hours: nn(r.hold_hours),
    max_leverage: nn(r.max_leverage),
    created_at: iso(r.created_at)!,
    archived: Boolean(r.archived),
  };
}

export interface DebriefDto {
  as_of: string;
  position_id: string;
  market: string;
  side: Side;
  leverage: number | null;
  net_usd: number | null;
  gross_usd: number | null;
  fees_usd: number | null;
  funding_usd: number | null;
  result_quality: ResultQuality;
  held: string;
  entry_price: number;
  exit_price: number | null;
  plan: { text: string; playbook: string | null } | null;
  what_happened: string | null;
  process: ProcessItem[];
  reason: string | null;
  events: DebriefEvent[];
  hidden: boolean;
}

export class TradeRecordService {
  private readonly lastRun = new Map<string, number>();
  private readonly running = new Map<string, Promise<ReconcileResult>>();
  private readonly log: (m: string) => void;

  constructor(private readonly deps: RecordDeps) {
    this.log = deps.logger ?? (() => {});
  }

  // ---------------------------------------------------------------- reading the record

  /** Closed trades, newest closed first. days: closed within that many days; account: one account only. */
  async closed(userId: string, opts: { days?: number | null; limit?: number; account?: 'practice' | 'live' } = {}): Promise<TradeRecord[]> {
    const params: unknown[] = [userId];
    let where = `p.user_id = $1 and p.status <> 'open' and p.closed_at is not null`;
    if (opts.days) {
      params.push(new Date(this.deps.now().getTime() - opts.days * 86400_000).toISOString());
      where += ` and p.closed_at >= $${params.length}`;
    }
    if (opts.account) where += opts.account === 'practice' ? ` and p.adapter = 'paper'` : ` and p.adapter = '${VENUE_ADAPTER}'`;
    const limit = opts.limit ? ` limit ${Math.max(1, Math.floor(opts.limit))}` : '';
    const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(`${RECORD_SELECT} where ${where} order by p.closed_at desc${limit}`, params);
    return rows.map(toRecord);
  }

  /** One closed trade by its row uuid. null when it is not this user's or still open. */
  async record(userId: string, id: string): Promise<TradeRecord | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(`${RECORD_SELECT} where p.id = $1 and p.user_id = $2 and p.status <> 'open'`, [id, userId]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  /** Record fields for these rows (open or closed), keyed by row uuid: for the position DTOs. */
  async fields(userId: string, ids: string[]): Promise<Map<string, { record: TradeRecord | null; playbook_id: string | null; had_plan: boolean; max_leverage: number | null }>> {
    const uuids = ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
    if (!uuids.length) return new Map();
    const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(`${RECORD_SELECT} where p.id = any($1::uuid[])`, [uuids]);
    return new Map(
      rows.map((r) => {
        const rec = r.status === 'open' ? null : toRecord(r);
        const ml = nn(r.max_leverage);
        return [String(r.id), { record: rec, playbook_id: (r.playbook_id as string | null) ?? null, had_plan: Boolean(r.had_plan), max_leverage: fin(ml) && ml > 0 ? ml : null }];
      }),
    );
  }

  // ---------------------------------------------------------------- the venue's history

  /** Whether this user's live history is read: on the live server, or once they have a live row. */
  async watchesVenue(userId: string): Promise<boolean> {
    if (!this.deps.venue) return false;
    if (this.deps.live) return true;
    const { rows } = await this.deps.db.asUser(userId).query(`select 1 from positions where user_id = $1 and adapter = $2 limit 1`, [userId, VENUE_ADAPTER]);
    return rows.length > 0;
  }

  private async wallet(userId: string): Promise<string | null> {
    const { rows } = await this.deps.db.asUser(userId).query<{ wallet_address: string }>(`select wallet_address from users where id = $1`, [userId]);
    return rows[0]?.wallet_address ?? null;
  }

  /**
   * Bring the live record up to date at most once a minute per user. Waits up to waitMs for it and
   * then carries on in the background; never throws (the record already holds sine's estimates).
   */
  async refresh(userId: string, opts: { waitMs?: number; force?: boolean; backfill?: boolean } = {}): Promise<void> {
    if (!(await this.watchesVenue(userId))) return;
    const last = this.lastRun.get(userId) ?? 0;
    if (!opts.force && Date.now() - last < RECONCILE_EVERY_MS && !this.running.has(userId)) return;
    let job = this.running.get(userId);
    if (!job) {
      this.lastRun.set(userId, Date.now());
      job = (async () => {
        const wallet = await this.wallet(userId);
        if (!wallet) return EMPTY_RESULT;
        return this.reconcile(userId, wallet, { backfill: opts.backfill });
      })()
        .catch((err) => {
          this.log(`record: venue history read failed: ${(err as Error).message}`);
          return EMPTY_RESULT;
        })
        .finally(() => this.running.delete(userId));
      this.running.set(userId, job);
    }
    const wait = opts.waitMs ?? 0;
    if (wait > 0) await Promise.race([job, new Promise((r) => setTimeout(r, wait))]);
  }

  /**
   * The scheduled pass: every user whose live history is read (on the live server, users signed in
   * within the week; otherwise users with a live row), one at a time, spaced for the venue's limit.
   */
  async refreshAll(spacingMs = 600): Promise<number> {
    if (!this.deps.venue) return 0;
    const { rows } = this.deps.live
      ? await this.deps.db.query<{ user_id: string }>(
          `select distinct user_id from sessions where revoked_at is null and expires_at > $1 and created_at > $2`,
          [this.deps.now().toISOString(), new Date(this.deps.now().getTime() - 7 * 86400_000).toISOString()],
        )
      : await this.deps.db.query<{ user_id: string }>(`select distinct user_id from positions where adapter = $1`, [VENUE_ADAPTER]);
    for (const [i, r] of rows.entries()) {
      if (i > 0 && spacingMs > 0) await new Promise((res) => setTimeout(res, spacingMs));
      await this.refresh(r.user_id, { force: true });
      await this.running.get(r.user_id);
    }
    return rows.length;
  }

  /** Wait for background reads (tests, shutdown). */
  async drain() {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  /**
   * Read the venue's position history for a wallet: one page of open positions (when wanted), then
   * closed ones newest closed first, up to maxPages pages or until they close before `since`.
   */
  async venueHistory(wallet: string, opts: { maxPages: number; since: number; open?: boolean }): Promise<VenueRecord[]> {
    const venue = this.deps.venue;
    if (!venue) return [];
    const out: VenueRecord[] = [];
    const page = async (status: 'open' | 'closed', cursor?: string) => {
      try {
        return await venue.positionHistory(wallet, { status, cursor, limit: 50 });
      } catch (err) {
        // No trader account at the venue (or no recorded fixture offline): no history.
        if ((err as { status?: number }).status === 404) return null;
        throw err;
      }
    };
    if (opts.open) {
      const r = await page('open');
      for (const s of r?.data ?? []) {
        const v = fromVenueSummary(s);
        if (v && v.status === 'open') out.push(v);
      }
    }
    let cursor: string | undefined;
    for (let i = 0; i < opts.maxPages; i++) {
      const r = await page('closed', cursor);
      if (!r) break;
      let older = false;
      for (const s of r.data) {
        const v = fromVenueSummary(s);
        if (!v || v.status !== 'closed') continue;
        if (v.closed_at && new Date(v.closed_at).getTime() < opts.since) {
          older = true;
          continue;
        }
        out.push(v);
      }
      if (older || !r.hasMore || !r.nextCursor) break;
      cursor = r.nextCursor;
    }
    return out;
  }

  /**
   * Match the user's live rows to the venue's position history and record what the venue knows:
   * the true open time of open positions; the exact result, fees, funding, exit price and close
   * kind of closed ones; and closed positions sine never saw (closed before sine watched, or in
   * another app), imported as closed trades. Idempotent: the venue's position id is unique per user.
   */
  async reconcile(userId: string, wallet: string, opts: { backfill?: boolean; maxPages?: number } = {}): Promise<ReconcileResult> {
    const db = this.deps.db.asUser(userId);
    const now = this.deps.now();
    const { rows: pendingRows } = await db.query<Record<string, unknown>>(
      `select id, external_id, side, status, opened_at, closed_at, venue_position_id, result_quality, events_synced_at from positions
       where user_id = $1 and adapter = $2 and external_id is not null
         and (status = 'open' or result_quality is distinct from 'exact'
              or (venue_position_id is not null and events_synced_at is null and closed_via is not null and closed_at > $3))`,
      [userId, VENUE_ADAPTER, new Date(now.getTime() - 2 * 86400_000).toISOString()],
    );
    const oldestPending = pendingRows.filter((r) => r.status !== 'open').reduce((m, r) => Math.min(m, new Date(iso(r.opened_at)!).getTime()), Infinity);
    const routineSince = Math.min(oldestPending - MATCH_SLACK_MS, now.getTime() - 7 * 86400_000);
    const since = opts.backfill ? Math.min(routineSince, now.getTime() - BACKFILL_DAYS * 86400_000) : routineSince;
    const history = await this.venueHistory(wallet, { maxPages: opts.maxPages ?? (opts.backfill ? 8 : 3), since, open: pendingRows.some((r) => r.status === 'open' && !r.venue_position_id) });
    const result: ReconcileResult = { read: history.length, matched: 0, exact: 0, imported: 0, events: 0 };
    if (!history.length && !pendingRows.length) return result;

    const known = new Set(
      (await db.query<{ venue_position_id: string }>(`select venue_position_id from positions where user_id = $1 and venue_position_id is not null`, [userId])).rows.map(
        (r) => r.venue_position_id,
      ),
    );
    const taken = new Set<string>(known);
    const rows: RowForMatch[] = pendingRows.map((r) => ({
      id: String(r.id),
      external_id: String(r.external_id),
      side: r.side as Side,
      status: r.status as RowForMatch['status'],
      opened_at: iso(r.opened_at)!,
      closed_at: iso(r.closed_at),
      venue_position_id: (r.venue_position_id as string | null) ?? null,
    }));
    const eventsDue: Array<{ rowId: string; venueId: string }> = [];
    for (const row of rows) {
      const v = matchVenue(row, history, row.venue_position_id ? new Set() : taken) ?? (row.venue_position_id ? null : overlapMatch(row, history, taken));
      if (!v) continue;
      taken.add(v.venue_position_id);
      result.matched++;
      if (row.status === 'open') {
        if (v.status !== 'open') continue;
        await db.query(`update positions set venue_position_id = $2, opened_at = least(opened_at, $3) where id = $1`, [row.id, v.venue_position_id, v.opened_at]);
        continue;
      }
      if (v.status !== 'closed') continue;
      await this.applyVenueRecord(db, row.id, v);
      if (v.terms.quality === 'exact') result.exact++;
      const pending = pendingRows.find((p) => p.id === row.id);
      if (!pending?.events_synced_at) eventsDue.push({ rowId: row.id, venueId: v.venue_position_id });
    }

    // Closed venue positions no row of sine's stands for: closed before sine watched, or elsewhere.
    for (const v of history) {
      if (v.status !== 'closed' || taken.has(v.venue_position_id) || !v.closed_at) continue;
      const imported = await this.importVenueRecord(db, userId, v);
      if (imported) result.imported++;
      taken.add(v.venue_position_id);
    }

    // The detailed story (adds and reductions) for trades sine watched: a few venue reads per run.
    for (const e of eventsDue.slice(0, EVENT_READS_PER_RUN)) {
      try {
        result.events += await this.importVenueEvents(db, userId, wallet, e.rowId, e.venueId);
      } catch (err) {
        this.log(`record: venue events read failed: ${(err as Error).message}`);
      }
    }
    if (result.exact || result.imported) this.log(`record: live history for a user: ${result.exact} exact, ${result.imported} imported`);
    return result;
  }

  private async applyVenueRecord(db: Db, rowId: string, v: VenueRecord) {
    const t = v.terms;
    await db.query(
      `update positions set venue_position_id = $2, opened_at = least(opened_at, $3), closed_at = $4, close_price = coalesce($5, close_price),
         entry_price = $6, size = greatest(size, $7), realized_pnl = coalesce($8, realized_pnl), fees_paid = coalesce($9, fees_paid),
         funding_settled = coalesce($10, funding_settled), result_quality = $11,
         status = case when $12 then 'liquidated' else 'closed' end, close_reason = case when $12 then 'liquidation' else coalesce(close_reason, 'user') end,
         closed_via = case when $12 then 'outside' else closed_via end
       where id = $1`,
      [rowId, v.venue_position_id, v.opened_at, v.closed_at, v.exit_price, v.entry_price, v.size, t.gross_usd, t.fees_usd, t.funding_usd, t.quality, v.liquidated],
    );
  }

  private async importVenueRecord(db: Db, userId: string, v: VenueRecord): Promise<boolean> {
    const t = v.terms;
    const ins = await db.query<{ id: string }>(
      `insert into positions (user_id, market, side, size, entry_price, leverage, opened_at, closed_at, close_price, adapter, external_id, status,
         realized_pnl, fees_paid, funding_settled, result_quality, close_reason, venue_position_id, max_leverage)
       values ($1, $2, $3, $4, $5, null, $6, $7, $8, $9, $10, $11, $12, coalesce($13::numeric, 0), coalesce($14::numeric, 0), $15, $16, $17, null)
       on conflict (user_id, venue_position_id) where venue_position_id is not null do nothing returning id`,
      [
        userId,
        v.market,
        v.side,
        v.size,
        v.entry_price,
        v.opened_at,
        v.closed_at,
        v.exit_price,
        VENUE_ADAPTER,
        `phoenix:${v.subaccount}:${v.market}`,
        v.liquidated ? 'liquidated' : 'closed',
        t.gross_usd,
        t.fees_usd,
        t.funding_usd,
        t.quality,
        v.liquidated ? 'liquidation' : 'user',
        v.venue_position_id,
      ],
    );
    const id = ins.rows[0]?.id;
    if (!id) return false;
    // Open and close from the summary; adds and reductions arrive when the events are read (debrief).
    await db.query(
      `insert into position_events (position_id, user_id, at, kind, size_before, size_after, price, realized_pnl, liquidation, quality, source, external_key)
       values ($1, $2, $3, 'opened', 0, $4, $5, null, false, 'exact', 'venue', 'summary:opened'),
              ($1, $2, $6, 'closed', null, 0, $7, $8, $9, 'exact', 'venue', 'summary:closed')
       on conflict do nothing`,
      [id, userId, v.opened_at, v.size, v.entry_price, v.closed_at, v.exit_price, t.gross_usd, v.liquidated],
    );
    return true;
  }

  /** Replace sine's own events for a live position with the venue's exact ones. Returns how many were stored. */
  private async importVenueEvents(db: Db, userId: string, wallet: string, rowId: string, venueId: string): Promise<number> {
    if (!this.deps.venue) return 0;
    const events = fromVenueEvents(await this.deps.venue.positionEvents(wallet, venueId));
    if (!events.length) return 0;
    await db.transaction(async (tx) => {
      await tx.query(`delete from position_events where position_id = $1 and source <> 'sine'`, [rowId]);
      for (const e of events) {
        await tx.query(
          `insert into position_events (position_id, user_id, at, kind, size_before, size_after, price, realized_pnl, funding, liquidation, quality, source, external_key)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'exact', 'venue', $11) on conflict do nothing`,
          [rowId, userId, e.at, e.kind, e.size_before, e.size_after, e.price, e.realized_pnl, e.funding, e.liquidation, e.external_key],
        );
      }
      await tx.query(`update positions set events_synced_at = $2 where id = $1 and status <> 'open'`, [rowId, this.deps.now().toISOString()]);
    });
    return events.length;
  }

  // ---------------------------------------------------------------- playbooks

  async playbooks(userId: string, opts: { includeArchived?: boolean } = {}): Promise<Playbook[]> {
    const { rows } = await this.deps.db
      .asUser(userId)
      .query<Record<string, unknown>>(`select * from playbooks where user_id = $1 ${opts.includeArchived ? '' : 'and not archived'} order by created_at, id`, [userId]);
    return rows.map(playbookDto);
  }

  async playbook(userId: string, id: string): Promise<Playbook | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(`select * from playbooks where id = $1 and user_id = $2`, [id, userId]);
    return rows[0] ? playbookDto(rows[0]) : null;
  }

  async createPlaybook(userId: string, input: PlaybookInput): Promise<Playbook> {
    const p = PlaybookInputSchema.parse(input);
    const ts = this.deps.now().toISOString();
    const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(
      `insert into playbooks (user_id, name, entry, wrong_if, hold_hours, max_leverage, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $7) returning *`,
      [userId, p.name, p.entry, JSON.stringify(p.wrong_if), p.hold_hours, p.max_leverage, ts],
    );
    return playbookDto(rows[0]!);
  }

  async updatePlaybook(userId: string, id: string, input: PlaybookInput): Promise<Playbook | null> {
    if (!(await this.playbook(userId, id))) return null;
    const p = PlaybookInputSchema.parse(input);
    const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(
      `update playbooks set name = $3, entry = $4, wrong_if = $5, hold_hours = $6, max_leverage = $7, updated_at = $8 where id = $1 and user_id = $2 returning *`,
      [id, userId, p.name, p.entry, JSON.stringify(p.wrong_if), p.hold_hours, p.max_leverage, this.deps.now().toISOString()],
    );
    return rows[0] ? playbookDto(rows[0]) : null;
  }

  /** Delete a playbook, or archive it when trades are tagged with it (their results keep its name). */
  async deletePlaybook(userId: string, id: string): Promise<'deleted' | 'archived' | null> {
    if (!(await this.playbook(userId, id))) return null;
    const db = this.deps.db.asUser(userId);
    const used = await db.query(`select 1 from positions where user_id = $1 and playbook_id = $2 limit 1`, [userId, id]);
    if (used.rows.length) {
      await db.query(`update playbooks set archived = true, updated_at = $3 where id = $1 and user_id = $2`, [id, userId, this.deps.now().toISOString()]);
      return 'archived';
    }
    await db.query(`delete from playbooks where id = $1 and user_id = $2`, [id, userId]);
    return 'deleted';
  }

  /**
   * Tag a position (row uuid) with a playbook, or untag it with null. When the position has no plan
   * yet, a plan is saved from the playbook for this position's entry price.
   */
  async tag(userId: string, rowId: string, playbookId: string | null): Promise<{ playbook_id: string | null; plan_saved: boolean }> {
    const db = this.deps.db.asUser(userId);
    const { rows } = await db.query<{ side: Side; entry_price: unknown }>(`select side, entry_price from positions where id = $1 and user_id = $2`, [rowId, userId]);
    const pos = rows[0];
    if (!pos) throw new OrderRejectedError('not_found', 'Position not found');
    let pb: Playbook | null = null;
    if (playbookId !== null) {
      pb = await this.playbook(userId, playbookId);
      if (!pb || pb.archived) throw new OrderRejectedError('not_found', 'Playbook not found');
    }
    await db.query(`update positions set playbook_id = $2 where id = $1`, [rowId, playbookId]);
    let planSaved = false;
    if (pb && !(await loadThesis(db, rowId))) {
      await saveThesis(db, rowId, planFromPlaybook(pb, pos.side, Number(pos.entry_price)), this.deps.now());
      planSaved = true;
    }
    return { playbook_id: playbookId, plan_saved: planSaved };
  }

  /** Results per playbook, then "Own plan" and "No plan". period_days null = all time. */
  async results(userId: string, days: number | null, opts: { reveal?: boolean } = {}) {
    const [trades, books, settings] = await Promise.all([
      this.closed(userId, { days }),
      this.playbooks(userId, { includeArchived: true }),
      loadSettings(this.deps.db.asUser(userId), userId),
    ]);
    const tagged = new Set(trades.map((t) => t.playbook_id).filter(Boolean));
    const listed = books.filter((b) => !b.archived || tagged.has(b.id));
    const rows: ResultRow[] = tallyResults(
      trades.map((t) => ({ playbook_id: t.playbook_id, had_plan: t.had_plan, result_usd: t.realized_pnl_usd, quality: t.result_quality, held_ms: t.held_ms })),
      listed,
    );
    const hidden = effectiveLevel(settings.hide_pnl, { reveal: opts.reveal }) !== 'show';
    return {
      as_of: this.deps.now().toISOString(),
      period_days: days,
      rows: hidden ? rows.map((r) => ({ ...r, net_usd: null })) : rows,
      note: RESULTS_NOTE,
      hidden,
    };
  }

  // ---------------------------------------------------------------- debrief

  /**
   * The debrief of a closed position (row uuid). With openToo, an open position (row uuid) gets its
   * story so far: events and plan, with no result (quality unknown, money null) and no process items.
   */
  async debrief(userId: string, id: string, opts: { reveal?: boolean; openToo?: boolean } = {}): Promise<DebriefDto | null> {
    let rec = await this.record(userId, id);
    let open = false;
    if (!rec && opts.openToo && /^[0-9a-f-]{36}$/i.test(id)) {
      const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(`${RECORD_SELECT} where p.id = $1 and p.user_id = $2 and p.status = 'open'`, [id, userId]);
      if (rows[0]) {
        const held = Math.max(0, this.deps.now().getTime() - new Date(iso(rows[0].opened_at)!).getTime());
        rec = { ...toRecord(rows[0]), held_ms: held, exit_price: null, gross_usd: null, fees_usd: null, funding_usd: null, net_usd: null, realized_pnl_usd: null, result_quality: 'unknown' };
        open = true;
      }
    }
    if (!rec) return null;
    const db = this.deps.db.asUser(userId);
    // A live trade's adds and reductions come from the venue's events, read once when first needed.
    if (rec.account === 'live' && this.deps.venue) {
      const { rows } = await db.query<{ venue_position_id: string | null; events_synced_at: unknown }>(`select venue_position_id, events_synced_at from positions where id = $1`, [id]);
      const vp = rows[0]?.venue_position_id;
      if (vp && !rows[0]?.events_synced_at) {
        const wallet = await this.wallet(userId);
        if (wallet) await this.importVenueEvents(db, userId, wallet, id, vp).catch((err) => this.log(`record: venue events read failed: ${(err as Error).message}`));
      }
    }
    const [settings, thesis, book, stored, alerts, reason] = await Promise.all([
      loadSettings(db, userId),
      loadThesis(db, id),
      rec.playbook_id ? this.playbook(userId, rec.playbook_id) : Promise.resolve(null),
      db.query<Record<string, unknown>>(`select * from position_events where position_id = $1 order by at, id`, [id]),
      db.query<Record<string, unknown>>(
        `select m.kind, m.body, m.created_at, t.data_snapshot from agent_messages m left join triggers t on t.id = m.trigger_id
         where m.position_id = $1 and m.kind not in ('close_checkin', 'welcome') order by m.created_at`,
        [id],
      ),
      closeReason(db, id),
    ]);
    const hidden = effectiveLevel(settings.hide_pnl, { reveal: opts.reveal }) !== 'show';
    const plan = planFacts(thesis);
    const close = { side: rec.side, opened_at: rec.opened_at, closed_at: rec.closed_at, exit_price: rec.exit_price, liquidated: rec.liquidated };
    const events: DebriefEvent[] = fillEvents(
      rec.market,
      stored.rows.map(
        (e): StoredEvent => ({
          at: iso(e.at)!,
          kind: e.kind as StoredEvent['kind'],
          size_before: nn(e.size_before),
          size_after: nn(e.size_after),
          price: nn(e.price),
          realized_pnl: nn(e.realized_pnl),
          liquidation: Boolean(e.liquidation),
          quality: e.quality as StoredEvent['quality'],
        }),
      ),
      hidden,
    );
    for (const a of alerts.rows) {
      const snap = (a.data_snapshot as Record<string, any> | null) ?? {};
      const price = nn(snap.market?.price ?? snap.position?.mark_price);
      events.push({ at: iso(a.created_at)!, kind: 'alert', title: ALERT_TITLES[String(a.kind)] ?? 'Alert', detail: String(a.body ?? '') || null, price });
    }
    if (thesis) {
      events.push({ at: thesis.created_at, kind: 'plan_changed', title: book && thesis.reasoning === (book.entry.trim() || book.name) ? `Plan saved from ${book.name}` : 'Plan saved', detail: thesis.reasoning, price: null });
      if (thesis.updated_at !== thesis.created_at) events.push({ at: thesis.updated_at, kind: 'plan_changed', title: 'Plan updated', detail: null, price: null });
    }
    const money = (x: number | null) => (hidden ? null : x);
    return {
      as_of: this.deps.now().toISOString(),
      position_id: rec.id,
      market: rec.market,
      side: rec.side,
      leverage: rec.max_leverage ?? rec.leverage,
      net_usd: money(rec.net_usd ?? (rec.result_quality === 'estimate' ? rec.gross_usd : null)),
      gross_usd: money(rec.gross_usd),
      fees_usd: money(rec.fees_usd),
      funding_usd: money(rec.funding_usd),
      result_quality: rec.result_quality,
      held: heldLabel(rec.held_ms),
      entry_price: rec.entry_price,
      exit_price: rec.exit_price,
      plan: thesis ? { text: thesis.reasoning, playbook: book?.name ?? null } : book ? { text: book.entry || book.name, playbook: book.name } : null,
      what_happened: open ? null : whatHappened(plan, close),
      process: open ? [] : processItems({ max_leverage: rec.max_leverage ?? rec.leverage, margin_usd: rec.margin_usd, rules: settings.rules, playbook: book, plan, close }),
      reason,
      events: sortEvents(events),
      hidden,
    };
  }
}

export interface ReconcileResult {
  read: number;
  matched: number;
  exact: number;
  imported: number;
  events: number;
}
const EMPTY_RESULT: ReconcileResult = { read: 0, matched: 0, exact: 0, imported: 0, events: 0 };

/**
 * A looser match for a closed row the strict rule missed (for example a row sine opened late): a
 * closed venue position on the same subaccount, market and side whose life overlaps the row's.
 * Used only so the venue position is not imported a second time as a separate trade.
 */
function overlapMatch(row: RowForMatch, history: VenueRecord[], taken: Set<string>): VenueRecord | null {
  if (row.status === 'open' || !row.closed_at) return null;
  const key = parseVenueId(row.external_id);
  if (!key) return null;
  const o = new Date(row.opened_at).getTime() - MATCH_SLACK_MS;
  const c = new Date(row.closed_at).getTime() + MATCH_SLACK_MS;
  return (
    history.find(
      (v) =>
        v.status === 'closed' &&
        v.closed_at &&
        !taken.has(v.venue_position_id) &&
        v.subaccount === key.subaccount &&
        v.market === key.market &&
        v.side === row.side &&
        new Date(v.opened_at).getTime() <= c &&
        new Date(v.closed_at).getTime() >= o,
    ) ?? null
  );
}

export function planFacts(t: Thesis | null): PlanFacts | null {
  if (!t) return null;
  return {
    lines: t.invalidations
      .filter((i) => i.type === 'price_level')
      .map((i) => ({ price: Number(i.params.price), direction: (i.params.direction as 'below' | 'above') ?? 'below', hit_at: i.hit_at })),
    horizon_ends_at: t.horizon_ends_at,
    target: t.target,
  };
}
