-- Agent chat replies carry cards (market and position snapshots the server builds from real data)
-- and actions (buttons the app shows: open a market, a pre-filled order to review, write a plan).
-- Additive: existing rows get empty lists. User messages always keep '[]'.
alter table agent_chat_messages add column cards jsonb not null default '[]'::jsonb;
alter table agent_chat_messages add column actions jsonb not null default '[]'::jsonb;
