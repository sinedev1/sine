-- The trade record: every closed position, practice or live, carries its result and how sure that
-- result is; adds, reductions and closes are kept as events (the position's story); playbooks are
-- the trader's named setups. Additive: nothing existing is removed.

-- ---------------------------------------------------------------- playbooks
create table playbooks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  -- when I take it, in the trader's words
  entry text not null default '',
  -- typed conditions like a plan's, relative forms allowed (move_against pct, time_elapsed hours)
  wrong_if jsonb not null default '[]'::jsonb,
  hold_hours numeric,
  max_leverage numeric,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index playbooks_user_idx on playbooks (user_id, created_at);

alter table playbooks enable row level security;
create policy playbooks_own on playbooks using (user_id = app_user_id());
grant select, insert, update, delete on playbooks to sine_app;

-- ---------------------------------------------------------------- the record on positions
alter table positions
  -- exact: from the fills (paper fills, or the venue's own position history); estimate: from the
  -- entry, size and the last price sine saw; unknown: no result could be had. null while open.
  add column result_quality text check (result_quality in ('exact', 'estimate', 'unknown')),
  -- highest leverage seen while the position was open
  add column max_leverage numeric,
  add column playbook_id uuid references playbooks(id) on delete set null,
  -- the venue's own position id (Phoenix position history), once matched
  add column venue_position_id text,
  -- last mark price sine saw for an open venue position (for an estimate when it disappears)
  add column last_mark numeric,
  -- funding settled over the life of the position (paid; negative = received), USD
  add column funding_settled numeric not null default 0,
  -- the trader's own one-tap reason for closing, if they gave one
  add column close_note text,
  -- sine: closed through a transaction built in sine; outside: gone at the venue without one
  add column closed_via text check (closed_via in ('sine', 'outside')),
  -- when the venue's events for this position were last imported
  add column events_synced_at timestamptz;

-- Imported venue positions have no leverage figure (cross margin): unknown, not zero.
alter table positions alter column leverage drop not null;

create unique index positions_venue_position_idx on positions (user_id, venue_position_id) where venue_position_id is not null;

-- Practice results are computed from simulated fills: exact by construction.
update positions set result_quality = 'exact', funding_settled = funding_accrued where adapter = 'paper' and status <> 'open';
update positions set result_quality = 'unknown' where adapter <> 'paper' and status <> 'open';
update positions set max_leverage = leverage where max_leverage is null;

-- ---------------------------------------------------------------- position events (the story)
create table position_events (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null references positions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  at timestamptz not null,
  kind text not null check (kind in ('opened', 'added', 'reduced', 'closed')),
  size_before numeric,
  size_after numeric,
  price numeric,
  realized_pnl numeric,
  fees numeric,
  funding numeric,
  liquidation boolean not null default false,
  -- exact: a fill (paper, or the venue's history); estimate: a size change sine saw between reads
  quality text not null default 'exact' check (quality in ('exact', 'estimate')),
  -- sine: paper fill; sync: seen between venue reads; venue: the venue's own history
  source text not null check (source in ('sine', 'sync', 'venue')),
  -- idempotency key per position (decision id, venue event id, ...)
  external_key text not null,
  unique (position_id, external_key)
);
create index position_events_position_idx on position_events (position_id, at);

alter table position_events enable row level security;
create policy position_events_own on position_events using (user_id = app_user_id());
grant select, insert, update, delete on position_events to sine_app;

-- Practice history so far, from the decision log (each confirmed fill wrote one decision).
insert into position_events (position_id, user_id, at, kind, size_after, price, realized_pnl, fees, source, external_key)
select d.position_id, d.user_id, d.created_at,
       case d.action when 'open' then 'opened' when 'add' then 'added' when 'reduce' then 'reduced' else 'closed' end,
       null, nullif(d.context->>'fill_price', '')::numeric, nullif(d.context->>'realized_pnl_usd', '')::numeric,
       nullif(d.context->>'fee_usd', '')::numeric, 'sine', 'decision:' || d.id
from decisions d join positions p on p.id = d.position_id
where p.adapter = 'paper' and d.context->>'adapter' = 'paper'
on conflict do nothing;

insert into position_events (position_id, user_id, at, kind, size_before, size_after, price, liquidation, source, external_key)
select p.id, p.user_id, p.closed_at, 'closed', p.size, 0, p.close_price, true, 'sine', 'liquidation'
from positions p where p.adapter = 'paper' and p.status = 'liquidated' and p.closed_at is not null
on conflict do nothing;
