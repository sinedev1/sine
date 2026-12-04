-- Agent chat: the trader asks the agent questions in the Agent tab and gets short, grounded answers.

create table agent_chat_messages (
  id uuid primary key default gen_random_uuid(),
  -- insertion order; breaks ties when the question and its answer share a timestamp
  seq bigint generated always as identity,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  text text not null,
  -- assistant replies only: which path wrote the text
  generator text check (generator in ('llm', 'template')),
  -- paper position id or a venue id like phoenix:...; not a foreign key
  position_id text,
  market text,
  -- assistant replies only: tool calls, fallback reason, model and tokens; never returned by the API
  evidence jsonb,
  created_at timestamptz not null default now()
);
create index agent_chat_messages_user_idx on agent_chat_messages (user_id, created_at desc, seq desc);

alter table agent_chat_messages enable row level security;
create policy agent_chat_messages_own on agent_chat_messages using (user_id = app_user_id());
grant select, insert, update, delete on agent_chat_messages to sine_app;

-- One row per chat reply that called the model. Kept when the trader clears the chat, so the
-- per-user daily cap cannot be reset by clearing.
create table agent_chat_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index agent_chat_usage_user_idx on agent_chat_usage (user_id, created_at desc);

alter table agent_chat_usage enable row level security;
create policy agent_chat_usage_own on agent_chat_usage using (user_id = app_user_id());
grant select, insert on agent_chat_usage to sine_app;
grant usage on all sequences in schema public to sine_app;
