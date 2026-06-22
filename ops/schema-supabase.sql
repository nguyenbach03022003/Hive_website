create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key,
  email text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default '',
  role text not null default 'operator' check (role in ('operator', 'senior', 'admin')),
  password_hash text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token text primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_sessions_expires_at on sessions (expires_at);

create table if not exists workflow_cases (
  id bigserial primary key,
  title text not null,
  owner_email text not null,
  raw_filename text not null,
  raw_path text not null unique,
  draft_path text not null default '',
  question_path text not null default '',
  synthesis_path text not null default '',
  llm_wiki_path text not null default '',
  hive_report_path text not null default '',
  handoff_path text not null default '',
  bee_page_path text not null default '',
  bee_report_path text not null default '',
  current_stage text not null,
  pr_verdict text not null default '',
  approval_status text not null default 'pending',
  llm_wiki_mode text not null default '',
  last_error text,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create index if not exists idx_workflow_cases_updated_at on workflow_cases (updated_at);

create table if not exists workflow_events (
  id bigserial primary key,
  case_id bigint not null references workflow_cases(id) on delete cascade,
  actor_email text not null,
  event_type text not null,
  details text not null,
  created_at timestamptz not null
);

create index if not exists idx_workflow_events_case_id on workflow_events (case_id);

create table if not exists sources (
  id bigserial primary key,
  workflow_case_id bigint null references workflow_cases(id) on delete set null,
  source_path text not null unique,
  raw_source_path text not null default '',
  file_name text not null,
  title text not null default '',
  source_type text not null default 'source',
  metadata_json jsonb not null default '{}'::jsonb,
  content text not null,
  content_sha256 char(64) not null,
  file_size bigint not null default 0,
  file_mtime timestamptz not null,
  bee_status text not null default 'pending',
  bee_attempts integer not null default 0,
  bee_last_error text,
  bee_processed_at timestamptz null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create index if not exists idx_sources_workflow_case_id on sources (workflow_case_id);
create index if not exists idx_sources_bee_status on sources (bee_status);
create index if not exists idx_sources_updated_at on sources (updated_at);

create table if not exists knowledge_items (
  id bigserial primary key,
  slug text not null unique,
  title text not null,
  type text not null default 'note',
  project text not null default '',
  chip text not null default '',
  status text not null default 'draft',
  tags_json jsonb not null default '[]'::jsonb,
  related_json jsonb null,
  wikilinks_json jsonb null,
  sources_json jsonb null,
  summary text,
  body text not null,
  source_path text not null unique,
  updated_at timestamptz not null
);

create index if not exists idx_knowledge_items_updated_at on knowledge_items (updated_at);

create table if not exists knowledge_item_sources (
  knowledge_item_id bigint not null references knowledge_items(id) on delete cascade,
  source_id bigint not null references sources(id) on delete cascade,
  created_at timestamptz not null,
  primary key (knowledge_item_id, source_id)
);

create index if not exists idx_knowledge_item_sources_source_id on knowledge_item_sources (source_id);

create table if not exists chat_sessions (
  id bigserial primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  title text not null default '',
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create index if not exists idx_chat_sessions_user_updated on chat_sessions (user_id, updated_at);

create table if not exists chat_messages (
  id bigserial primary key,
  session_id bigint not null references chat_sessions(id) on delete cascade,
  role text not null,
  content text not null,
  sources_json jsonb null,
  model text not null default '',
  retrieval_mode text not null default '',
  created_at timestamptz not null
);

create index if not exists idx_chat_messages_session_created on chat_messages (session_id, created_at, id);
