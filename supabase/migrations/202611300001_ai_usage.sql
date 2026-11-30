-- Fair-use AI rate limiting and daily usage counters (private to backend).
create schema if not exists ai;
revoke all on schema ai from public, anon, authenticated;

create table if not exists ai.usage_counters (
  subject text not null,
  window_kind text not null check (window_kind in ('minute', 'day')),
  window_key text not null,
  used integer not null default 0 check (used >= 0),
  updated_at timestamptz not null default now(),
  primary key (subject, window_kind, window_key)
);

create index if not exists ai_usage_counters_updated_at_idx
  on ai.usage_counters (updated_at);
