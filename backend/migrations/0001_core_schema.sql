-- sine core schema. Plain Postgres so it runs on PGlite locally and on Supabase later.
-- Table and column names follow the build brief's Data model; extra columns are additive.

create table users (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null unique,
  created_at timestamptz not null default now()
);

create table settings (
  user_id uuid primary key references users(id) on delete cascade,
  agent_enabled boolean not null default true,
  checkins_enabled boolean not null default true,
  -- all: every notification; important: medium and high; critical: high severity only
  notify_level text not null default 'important' check (notify_level in ('all', 'important', 'critical')),
  -- {"start":"22:00","end":"07:00","tz":"UTC"} or null for none
  quiet_hours jsonb,
  -- leverage above which the agent mentions liquidation distance; null disables the nudge
  max_leverage_nudge numeric,
  -- show: everything; positions: hide per-position P&L; all: hide balances and P&L
  hide_pnl text not null default 'show' check (hide_pnl in ('show', 'positions', 'all')),
  digest_cadence text not null default 'daily' check (digest_cadence in ('daily', 'weekly', 'off')),
  -- per-user trigger thresholds; defaults live in code
  trigger_thresholds jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table positions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  market text not null,
  side text not null check (side in ('long', 'short')),
  size numeric not null,
  entry_price numeric not null,
  leverage numeric not null,
  liq_price numeric,
  collateral numeric,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  close_price numeric,
  adapter text not null,
  external_id text,
  horizon_class text check (horizon_class in ('short', 'medium', 'long'))
);
create index positions_user_open_idx on positions (user_id) where closed_at is null;

create table theses (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null unique references positions(id) on delete cascade,
  reasoning text not null,
  -- structured horizon, e.g. {"days":30} or {"until":"2027-01-01"}
  horizon jsonb,
  target numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table invalidations (
  id uuid primary key default gen_random_uuid(),
  thesis_id uuid not null references theses(id) on delete cascade,
  type text not null check (type in ('price_level', 'time_elapsed', 'funding_above', 'oi_drop', 'custom_text')),
  params jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('active', 'hit', 'cleared')),
  hit_at timestamptz,
  created_at timestamptz not null default now()
);
create index invalidations_thesis_idx on invalidations (thesis_id);

create table triggers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  position_id uuid references positions(id) on delete set null,
  kind text not null,
  severity text not null default 'medium' check (severity in ('low', 'medium', 'high')),
  fired_at timestamptz not null default now(),
  data_snapshot jsonb not null default '{}'::jsonb
);
create index triggers_user_idx on triggers (user_id, fired_at desc);

create table agent_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  position_id uuid references positions(id) on delete set null,
  trigger_id uuid references triggers(id) on delete set null,
  kind text not null,
  body text not null,
  -- the data points the message relied on
  evidence jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  dismissed_at timestamptz,
  user_action text check (user_action in ('dismissed', 'read', 'acted'))
);
create index agent_messages_user_idx on agent_messages (user_id, created_at desc);

create table decisions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  position_id uuid references positions(id) on delete set null,
  action text not null check (action in ('open', 'close', 'add', 'reduce')),
  followed_plan boolean,
  context jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index decisions_user_idx on decisions (user_id, created_at desc);

create table user_memory (
  user_id uuid not null references users(id) on delete cascade,
  key text not null,
  value text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- Derived metrics per asset and lookback window ('7d', '30d', '90d', '365d').
-- funding_pctile and oi_flags describe the current state and are stored on the '30d' row.
create table market_stats (
  asset text not null,
  "window" text not null,
  volatility numeric,            -- annualized realized volatility (stdev of daily log returns * sqrt(365))
  volatility_daily numeric,      -- stdev of daily log returns
  move_distribution jsonb,       -- daily and hourly move distribution, "once every N days" table
  max_drawdown jsonb,            -- max drawdown and recovery over the window
  funding_pctile jsonb,          -- funding percentile vs own history, with coverage
  oi_flags jsonb,                -- open-interest change flags
  sample_count integer,
  data_from timestamptz,
  data_to timestamptz,
  updated_at timestamptz not null default now(),
  primary key (asset, "window")
);

-- Point-in-time funding and open interest. CoinGecko has no funding history endpoint,
-- so sine builds its own history by snapshotting on a schedule.
create table market_snapshots (
  id bigint generated always as identity primary key,
  asset text not null,
  taken_at timestamptz not null default now(),
  price numeric,
  funding_rate numeric,          -- percent per funding interval, OI-weighted across venues
  open_interest numeric,         -- USD
  source text not null,          -- e.g. 'coingecko:/derivatives/underlyings'
  raw jsonb
);
create index market_snapshots_asset_time_idx on market_snapshots (asset, taken_at desc);

create table reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  period text not null,
  body text not null,
  scores jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index reviews_user_idx on reviews (user_id, created_at desc);
