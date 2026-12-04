-- Milestone 2: wallet sign-in, paper trading, pending (unsigned) transactions and trigger state.
-- Also creates the restricted role the API uses for per-user queries, so row-level security
-- is enforced (the service's own login role owns the tables and would bypass RLS).

-- ---------------------------------------------------------------- restricted role for per-user queries
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'sine_app') then
    create role sine_app nologin;
  end if;
end $$;
-- Let the connecting role switch to sine_app (needed on Supabase, where it is not a superuser).
do $$
begin
  execute format('grant sine_app to %I', current_user);
exception when others then null;
end $$;

-- ---------------------------------------------------------------- auth
create table auth_nonces (
  nonce text primary key,
  wallet_address text not null,
  message text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index auth_nonces_wallet_idx on auth_nonces (wallet_address);

-- Session tokens are stored only as SHA-256 hashes.
create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index sessions_user_idx on sessions (user_id);

-- ---------------------------------------------------------------- paper trading
create table paper_accounts (
  user_id uuid primary key references users(id) on delete cascade,
  -- free cash not locked as position collateral, USD
  balance_usd numeric not null,
  starting_balance_usd numeric not null,
  realized_pnl_usd numeric not null default 0,
  fees_paid_usd numeric not null default 0,
  funding_paid_usd numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table positions
  add column status text not null default 'open' check (status in ('open', 'closed', 'liquidated')),
  add column fees_paid numeric not null default 0,
  -- funding paid by the position (negative = received), USD
  add column funding_accrued numeric not null default 0,
  add column funding_accrued_at timestamptz,
  add column realized_pnl numeric,
  add column close_reason text check (close_reason in ('user', 'liquidation'));

-- Built but not yet confirmed transactions. Paper ones are simulated; live ones would be unsigned txs.
create table pending_txs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  adapter text not null,
  kind text not null check (kind in ('open', 'add', 'close', 'reduce')),
  position_id uuid references positions(id) on delete cascade,
  request jsonb not null,
  quote jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  result jsonb
);
create index pending_txs_user_idx on pending_txs (user_id, created_at desc);

-- ---------------------------------------------------------------- triggers
alter table triggers
  add column notify boolean not null default false,
  -- why it did or did not notify: high_severity, notify_level, quiet_hours, log_only, inline_checkin, ...
  add column notify_reason text,
  add column dedupe_key text;
create index triggers_dedupe_idx on triggers (user_id, dedupe_key, fired_at desc);

-- Re-arm state for triggers that fire once per crossing (for example each liquidation-distance level).
create table trigger_state (
  user_id uuid not null references users(id) on delete cascade,
  key text not null,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table invalidations
  add column hit_snapshot jsonb;

-- ---------------------------------------------------------------- RLS for the new per-user tables
alter table paper_accounts enable row level security;
create policy paper_accounts_own on paper_accounts using (user_id = app_user_id());

alter table pending_txs enable row level security;
create policy pending_txs_own on pending_txs using (user_id = app_user_id());

alter table trigger_state enable row level security;
create policy trigger_state_own on trigger_state using (user_id = app_user_id());

alter table sessions enable row level security;
create policy sessions_own on sessions using (user_id = app_user_id());

-- auth_nonces is pre-login data: only the service role touches it (no grant to sine_app).

-- ---------------------------------------------------------------- grants for sine_app
grant usage on schema public to sine_app;
grant select, insert, update, delete on
  users, settings, positions, theses, invalidations, triggers, agent_messages, decisions,
  user_memory, reviews, paper_accounts, pending_txs, trigger_state
  to sine_app;
grant select on market_stats, market_snapshots to sine_app;
grant usage on all sequences in schema public to sine_app;
