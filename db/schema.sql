-- OpenLead V2-lite schema (Supabase / PostgreSQL)
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run: uses IF NOT EXISTS / OR REPLACE / ON CONFLICT.
-- Row Level Security is ON for every table with no policies, so only the
-- service_role key (kept in an n8n credential) can read or write.
-- Never put the service_role key in the repo, a workflow export or a frontend.

-- ------------------------------------------------------------------
-- Core entities
-- ------------------------------------------------------------------
create table if not exists campaigns (
  id            uuid primary key default gen_random_uuid(),
  campaign_code text unique not null,               -- V1 id such as CMP-2026-F2D0
  campaign_type text not null check (campaign_type in ('b2b','talent')),
  prompt        text,
  criteria      jsonb not null default '{}'::jsonb,
  max_leads     int  not null default 30 check (max_leads between 1 and 100),
  status        text not null default 'active'
                check (status in ('active','paused','stopped','done')),
  source        text not null default 'v2',         -- 'v1' for imported rows
  created_at    timestamptz not null default now()
);

create table if not exists companies (
  id                uuid primary key default gen_random_uuid(),
  normalized_domain text unique not null,
  company_name      text,
  headquarters_city text,
  website_url       text,
  source            text not null default 'v2',
  first_seen_at     timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Personal data: keep only what the campaign needs.
create table if not exists people (
  id            uuid primary key default gen_random_uuid(),
  full_name     text,
  email         text,
  email_status  text check (email_status in
                ('VALID','SYNTAX_VALID','INVALID_SYNTAX','NO_MX','DISPOSABLE','GENERIC_INBOX','UNAVAILABLE')),
  email_inferred boolean not null default false,    -- inferred pattern, never verified
  created_at    timestamptz not null default now()
);
create unique index if not exists people_email_uq on people (lower(email)) where email is not null;

create table if not exists sources (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid references companies(id) on delete cascade,
  url            text not null,
  source_type    text not null check (source_type in
                 ('official_site','search_result','reddit','directory','registry','other')),
  evidence_class text not null check (evidence_class in
                 ('primary','corroborating','secondary','inference')),
  content_hash   text,                              -- sha256 of cleaned text
  http_status    int,
  retrieved_at   timestamptz not null default now(),
  unique (url, content_hash)
);
create index if not exists sources_company_idx on sources (company_id);

create table if not exists company_people (
  company_id uuid not null references companies(id) on delete cascade,
  person_id  uuid not null references people(id)    on delete cascade,
  role_title text,
  source_id  uuid references sources(id),
  status     text not null default 'unverified'
             check (status in ('unverified','supported','corroborated','contradicted')),
  primary key (company_id, person_id)
);

-- ------------------------------------------------------------------
-- Evidence: one row per claim
-- ------------------------------------------------------------------
create table if not exists claims (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references companies(id) on delete cascade,
  person_id           uuid references people(id),
  campaign_id         uuid references campaigns(id),
  claim_type          text not null check (claim_type in
                      ('domain','location','services','size','leadership',
                       'contact_role','hiring','email')),
  claim_value         text,
  source_id           uuid references sources(id),
  evidence_excerpt    text,                         -- verbatim text from the page
  observed_at         timestamptz not null default now(),
  valid_until         timestamptz,
  verification_status text not null default 'unknown'
                      check (verification_status in
                      ('supported','corroborated','contradicted','unresolved','unknown')),
  reviewer            text,
  claim_version       int not null default 1,
  created_at          timestamptz not null default now(),
  -- A claim can only be supported or corroborated if it has a source and an excerpt.
  constraint supported_needs_evidence check (
    verification_status not in ('supported','corroborated')
    or (source_id is not null and evidence_excerpt is not null)
  )
);
create index if not exists claims_company_idx on claims (company_id, claim_type);

-- Refresh thresholds from the blueprint (initial heuristics, configurable).
create table if not exists field_freshness (
  claim_type   text primary key,
  refresh_days int not null check (refresh_days > 0)
);
insert into field_freshness (claim_type, refresh_days) values
  ('domain',180), ('location',180), ('services',120), ('leadership',60),
  ('contact_role',45), ('hiring',30), ('email',30),
  ('size',180)                                      -- assumption: blueprint gives no size interval
on conflict (claim_type) do nothing;

-- ------------------------------------------------------------------
-- Scores (versioned, three separate dimensions)
-- ------------------------------------------------------------------
create table if not exists scores (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references companies(id) on delete cascade,
  campaign_id       uuid not null references campaigns(id) on delete cascade,
  score_version     text not null,                  -- e.g. 'v2.0-draft'
  fit_score         int check (fit_score between 0 and 100),
  evidence_score    int check (evidence_score between 0 and 100),
  opportunity_score int check (opportunity_score between 0 and 100),  -- stays null until signals exist
  components        jsonb not null default '{}'::jsonb,
  computed_at       timestamptz not null default now(),
  unique (company_id, campaign_id, score_version)
);

-- ------------------------------------------------------------------
-- Review, audit, suppression
-- ------------------------------------------------------------------
create table if not exists review_queue (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references companies(id) on delete cascade,
  campaign_id   uuid not null references campaigns(id) on delete cascade,
  state         text not null default 'pending'
                check (state in ('pending','accepted','rejected','quarantined','promoted')),
  decision_note text,
  decided_by    text,
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  unique (company_id, campaign_id)
);

create table if not exists audit_logs (
  id          bigint generated always as identity primary key,
  entity_type text not null,
  entity_id   uuid,
  action      text not null,
  actor       text not null default 'system',
  before_data jsonb,
  after_data  jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists audit_entity_idx on audit_logs (entity_type, entity_id);

create table if not exists suppression (
  id       uuid primary key default gen_random_uuid(),
  email    text,
  domain   text,
  reason   text,
  added_at timestamptz not null default now(),
  check (email is not null or domain is not null)
);
create unique index if not exists suppression_email_uq  on suppression (lower(email))  where email  is not null;
create unique index if not exists suppression_domain_uq on suppression (lower(domain)) where domain is not null;

-- ------------------------------------------------------------------
-- Operations: runs and quota
-- ------------------------------------------------------------------
create table if not exists workflow_runs (
  id            uuid primary key default gen_random_uuid(),
  workflow_name text not null,
  execution_id  text,
  campaign_id   uuid references campaigns(id),
  status        text not null default 'running'
                check (status in ('running','success','failed','stopped')),
  error         text,
  retries       int not null default 0,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz
);

create table if not exists provider_limits (
  provider      text primary key,
  daily_limit   int not null check (daily_limit >= 0),
  monthly_limit int
);
-- PLACEHOLDERS: replace with your real free-tier limits after checking each
-- provider's official pricing page. A provider with no row is treated as no quota.
insert into provider_limits (provider, daily_limit, monthly_limit) values
  ('serpapi', 8, null),
  ('groq',    120, null)
on conflict (provider) do nothing;

create table if not exists provider_usage (
  id           uuid primary key default gen_random_uuid(),
  provider     text not null,
  request_type text,
  usage_date   date not null default current_date,
  units        int  not null default 1 check (units > 0),
  campaign_id  uuid references campaigns(id),
  created_at   timestamptz not null default now()
);
create index if not exists usage_day_idx on provider_usage (provider, usage_date);

-- Default-deny quota check: no limit row, or limit reached => false (stop safely).
create or replace function provider_has_quota(p text)
returns boolean language sql stable as $$
  select coalesce((select sum(units) from provider_usage
                   where provider = p and usage_date = current_date), 0)
       < coalesce((select daily_limit from provider_limits where provider = p), 0)
$$;

-- ------------------------------------------------------------------
-- Views
-- ------------------------------------------------------------------
create or replace view v_claims_fresh with (security_invoker = true) as
select c.*,
       case
         when c.verification_status = 'unknown' then 'unknown'
         when now() > coalesce(c.valid_until,
                               c.observed_at + make_interval(days => coalesce(f.refresh_days, 90)))
           then 'stale'
         else 'fresh'
       end as computed_freshness
from claims c
left join field_freshness f using (claim_type);

create or replace view v_provider_today with (security_invoker = true) as
select l.provider,
       l.daily_limit,
       coalesce(sum(u.units) filter (where u.usage_date = current_date), 0) as used_today
from provider_limits l
left join provider_usage u on u.provider = l.provider
group by l.provider, l.daily_limit;

-- ------------------------------------------------------------------
-- Security: RLS on, no policies => only service_role can access
-- ------------------------------------------------------------------
alter table campaigns       enable row level security;
alter table companies       enable row level security;
alter table people          enable row level security;
alter table sources         enable row level security;
alter table company_people  enable row level security;
alter table claims          enable row level security;
alter table field_freshness enable row level security;
alter table scores          enable row level security;
alter table review_queue    enable row level security;
alter table audit_logs      enable row level security;
alter table suppression     enable row level security;
alter table workflow_runs   enable row level security;
alter table provider_limits enable row level security;
alter table provider_usage  enable row level security;
