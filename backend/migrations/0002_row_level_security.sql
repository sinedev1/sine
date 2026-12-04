-- Row-level security: a wallet can only read its own rows.
-- The API sets the session variable app.user_id per request (set_config('app.user_id', $1, true)).
-- This avoids Supabase-only functions like auth.uid() so the same policies run on PGlite and Supabase.
-- Note: table owners and superusers bypass RLS. The service enforces ownership in its queries too;
-- these policies are the second line of defence for any role that is not the owner.

create or replace function app_user_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

alter table users enable row level security;
create policy users_own on users using (id = app_user_id());

alter table settings enable row level security;
create policy settings_own on settings using (user_id = app_user_id());

alter table positions enable row level security;
create policy positions_own on positions using (user_id = app_user_id());

alter table theses enable row level security;
create policy theses_own on theses using (
  exists (select 1 from positions p where p.id = theses.position_id and p.user_id = app_user_id())
);

alter table invalidations enable row level security;
create policy invalidations_own on invalidations using (
  exists (
    select 1 from theses t join positions p on p.id = t.position_id
    where t.id = invalidations.thesis_id and p.user_id = app_user_id()
  )
);

alter table triggers enable row level security;
create policy triggers_own on triggers using (user_id = app_user_id());

alter table agent_messages enable row level security;
create policy agent_messages_own on agent_messages using (user_id = app_user_id());

alter table decisions enable row level security;
create policy decisions_own on decisions using (user_id = app_user_id());

alter table user_memory enable row level security;
create policy user_memory_own on user_memory using (user_id = app_user_id());

alter table reviews enable row level security;
create policy reviews_own on reviews using (user_id = app_user_id());

-- market_stats and market_snapshots are public market data: no RLS.
