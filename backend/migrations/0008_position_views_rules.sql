-- "Since you last looked": the figures of a position when the trader last left its market screen.
-- One row per position (the positions row uuid, so practice and live positions work the same way);
-- POST /positions/{id}/seen replaces it. Additive: nothing existing changes.
create table position_views (
  position_id uuid primary key references positions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  -- mark, pnl_usd, collateral_usd, size, liq_distance_pct, funding_rate_pct_per_hour
  snapshot jsonb not null,
  seen_at timestamptz not null default now()
);
create index position_views_user_idx on position_views (user_id);

alter table position_views enable row level security;
create policy position_views_own on position_views using (user_id = app_user_id());
grant select, insert, update, delete on position_views to sine_app;

-- The trader's own rules (maximum leverage, maximum margin per trade, daily loss limit). Reminders
-- only: nothing is ever blocked. Defaults live in code; '{}' means none set.
alter table settings add column rules jsonb not null default '{}'::jsonb;
