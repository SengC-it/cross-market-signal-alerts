create table if not exists signal_candidates (
  candidate_key text primary key,
  trigger_time timestamptz not null,
  selection_day date not null,
  symbol text not null,
  strategy_id text not null,
  direction text not null check (direction in ('LONG', 'SHORT')),
  segment text not null,
  score double precision,
  score_components jsonb not null default '{}'::jsonb,
  raw_features jsonb not null default '{}'::jsonb,
  execution_plan jsonb not null default '{}'::jsonb,
  selected boolean not null default false,
  rejection_reason text,
  outcome jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists signal_candidates_day_score_idx
  on signal_candidates (selection_day, score desc);
create index if not exists signal_candidates_symbol_time_idx
  on signal_candidates (symbol, trigger_time desc);
create index if not exists signal_candidates_strategy_segment_idx
  on signal_candidates (strategy_id, segment, direction, trigger_time desc);

create table if not exists daily_signal_selections (
  selection_day date not null,
  candidate_key text not null references signal_candidates(candidate_key) on delete cascade,
  symbol text not null,
  direction text not null check (direction in ('LONG', 'SHORT')),
  score double precision not null,
  selected_at timestamptz not null default now(),
  primary key (selection_day, candidate_key),
  unique (selection_day, symbol)
);

create index if not exists daily_signal_selections_day_direction_idx
  on daily_signal_selections (selection_day, direction);

alter table signal_candidates enable row level security;
alter table daily_signal_selections enable row level security;
