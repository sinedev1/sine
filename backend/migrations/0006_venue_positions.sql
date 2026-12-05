-- Plans on the live venue. A Phoenix position the agent watches gets a positions row
-- (adapter 'phoenix', external_id like 'phoenix:0:SOL'), so theses, triggers and agent messages
-- keep their existing uuid foreign keys. Additive: no existing row is changed. Paper rows have
-- a null external_id, so the index cannot conflict with data already stored.
create unique index if not exists positions_venue_open_idx
  on positions (user_id, adapter, external_id)
  where external_id is not null and status = 'open';
