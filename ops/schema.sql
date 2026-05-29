create table if not exists users (
  id bigint unsigned not null auto_increment primary key,
  email varchar(255) not null unique,
  display_name varchar(255) not null default '',
  role varchar(32) not null default '',
  password_hash varchar(255) not null default '',
  created_at datetime(3) not null
);

create table if not exists sessions (
  token varchar(128) not null primary key,
  user_id bigint unsigned not null,
  expires_at datetime(3) not null,
  created_at datetime(3) not null,
  constraint fk_sessions_user foreign key (user_id) references users(id) on delete cascade,
  index idx_sessions_expires_at (expires_at)
);

create table if not exists workflow_cases (
  id bigint unsigned not null auto_increment primary key,
  title varchar(255) not null,
  owner_email varchar(255) not null,
  raw_filename varchar(255) not null,
  raw_path varchar(1024) not null unique,
  draft_path varchar(1024) not null default '',
  question_path varchar(1024) not null default '',
  synthesis_path varchar(1024) not null default '',
  llm_wiki_path varchar(1024) not null default '',
  hive_report_path varchar(1024) not null default '',
  handoff_path varchar(1024) not null default '',
  bee_page_path varchar(1024) not null default '',
  bee_report_path varchar(1024) not null default '',
  current_stage varchar(64) not null,
  pr_verdict varchar(32) not null default '',
  approval_status varchar(32) not null default 'pending',
  llm_wiki_mode varchar(64) not null default '',
  last_error text,
  created_at datetime(3) not null,
  updated_at datetime(3) not null,
  index idx_workflow_cases_updated_at (updated_at)
);

create table if not exists workflow_events (
  id bigint unsigned not null auto_increment primary key,
  case_id bigint unsigned not null,
  actor_email varchar(255) not null,
  event_type varchar(64) not null,
  details mediumtext not null,
  created_at datetime(3) not null,
  constraint fk_workflow_events_case foreign key (case_id) references workflow_cases(id) on delete cascade,
  index idx_workflow_events_case_id (case_id)
);

create table if not exists knowledge_items (
  id bigint unsigned not null auto_increment primary key,
  slug varchar(255) not null unique,
  title varchar(255) not null,
  type varchar(64) not null default 'note',
  project varchar(255) not null default '',
  chip varchar(255) not null default '',
  status varchar(64) not null default 'draft',
  tags_json json not null,
  summary text,
  body mediumtext not null,
  source_path varchar(1024) not null unique,
  updated_at datetime(3) not null,
  index idx_knowledge_items_updated_at (updated_at)
);

create table if not exists chat_sessions (
  id bigint unsigned not null auto_increment primary key,
  user_id bigint unsigned not null,
  title varchar(255) not null default '',
  created_at datetime(3) not null,
  updated_at datetime(3) not null,
  constraint fk_chat_sessions_user foreign key (user_id) references users(id) on delete cascade,
  index idx_chat_sessions_user_updated (user_id, updated_at)
);

create table if not exists chat_messages (
  id bigint unsigned not null auto_increment primary key,
  session_id bigint unsigned not null,
  role varchar(32) not null,
  content mediumtext not null,
  sources_json json null,
  model varchar(128) not null default '',
  retrieval_mode varchar(64) not null default '',
  created_at datetime(3) not null,
  constraint fk_chat_messages_session foreign key (session_id) references chat_sessions(id) on delete cascade,
  index idx_chat_messages_session_created (session_id, created_at, id)
);
