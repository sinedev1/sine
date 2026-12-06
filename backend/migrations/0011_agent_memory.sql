-- What the agent keeps about the trader: user_memory gains an id (so a note can be edited or
-- removed from the app), where the note came from and when it was first written.
--   source: 'you' (written in the app), 'remember' (the trader said "remember that ..." in chat),
--           'chat' (saved by the chat model from something the trader stated).
alter table user_memory add column id uuid not null default gen_random_uuid();
alter table user_memory add column source text not null default 'chat';
alter table user_memory add column created_at timestamptz not null default now();
update user_memory set created_at = updated_at;
create unique index user_memory_id_idx on user_memory (id);
