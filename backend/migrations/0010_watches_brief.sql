-- Watches: things the trader asked sine to watch, in their own words, with the structured rule sine
-- understood (confirmed by the trader before it is saved). The trigger engine evaluates them; a
-- watch fires once when its rule becomes true and re-arms when it is false again.
create table watches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  text text not null,
  summary text not null,
  -- {metric, market, position_id, op, value, window, unit}
  rule jsonb not null,
  paused boolean not null default false,
  -- false after firing, until the rule is false again
  armed boolean not null default true,
  created_at timestamptz not null default now(),
  last_fired_at timestamptz
);
create index watches_user_idx on watches (user_id, created_at);

alter table watches enable row level security;
create policy watches_own on watches using (user_id = app_user_id());
grant select, insert, update, delete on watches to sine_app;

-- The daily brief: when the trader last opened the app, and the figures then (account value,
-- positions, plan lines met), so the next brief says what changed since.
create table app_opens (
  user_id uuid primary key references users(id) on delete cascade,
  seen_at timestamptz not null,
  snapshot jsonb not null default '{}'::jsonb
);

alter table app_opens enable row level security;
create policy app_opens_own on app_opens using (user_id = app_user_id());
grant select, insert, update, delete on app_opens to sine_app;
