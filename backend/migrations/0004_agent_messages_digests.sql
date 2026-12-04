-- Milestone 3: agent messages (alerts and check-ins), recap digests and the LLM usage log.

alter table agent_messages
  -- llm or template: which path wrote the body
  add column generator text not null default 'template' check (generator in ('llm', 'template')),
  add column model text,
  add column severity text check (severity in ('low', 'medium', 'high')),
  -- whether the trigger behind it notified (push); the feed shows every message either way
  add column notified boolean not null default false,
  add column notify_reason text,
  -- structured payload (the check-in card), null for plain alerts
  add column card jsonb,
  add column updated_at timestamptz not null default now();
create index agent_messages_trigger_idx on agent_messages (trigger_id);

-- Recap digests: one row per period, generated on the user's cadence or on demand.
create table digests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  cadence text not null check (cadence in ('daily', 'weekly', 'on_demand')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  body text not null,
  -- structured content: positions, thesis status, attention items, portfolio result, equity
  data jsonb not null default '{}'::jsonb,
  generator text not null default 'template' check (generator in ('llm', 'template')),
  model text,
  created_at timestamptz not null default now()
);
create index digests_user_idx on digests (user_id, created_at desc);

alter table digests enable row level security;
create policy digests_own on digests using (user_id = app_user_id());
grant select, insert, update, delete on digests to sine_app;

-- One row per Claude API request: tokens and estimated cost. Service-side only.
create table llm_calls (
  id bigint generated always as identity primary key,
  user_id uuid references users(id) on delete set null,
  purpose text not null,
  model text not null,
  source text not null,            -- live or fixture
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cache_read_tokens integer not null default 0,
  cost_usd numeric not null default 0,
  latency_ms integer,
  outcome text not null,           -- ok, timeout, error, guard_rejected, budget
  created_at timestamptz not null default now()
);
