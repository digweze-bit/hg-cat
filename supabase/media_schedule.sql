-- ── MEDIA SCHEDULE ──────────────────────────────────────────
-- The posting rhythm for each house: what goes out where, on which weekdays.
-- A rule never changes its days in place. When the rhythm changes the old
-- rule is closed (ends_on) and a new one starts, so past weeks are still
-- judged against the schedule that applied at the time.

-- Blog and YouTube posts can now be stored alongside social posts.
alter table public.media_entries drop constraint if exists media_entries_channel_check;
alter table public.media_entries add constraint media_entries_channel_check
  check (channel in ('instagram','facebook','x','tiktok','linkedin','whatsapp','blog','youtube'));

create table if not exists public.media_schedule_rules (
  id          uuid default uuid_generate_v4() primary key,
  brand       text not null check (brand in ('hourglass','picturebox','adire')),
  channel     text not null check (channel in (
                'instagram','facebook','x','tiktok','linkedin','whatsapp',
                'blog','youtube','newsletter','wordpress','artsy')),
  task        text not null default 'post' check (task in ('post','check')),
  label       text,
  weekdays    smallint[] not null default '{}',   -- ISO: 1 = Monday ... 7 = Sunday. Empty = to be decided
  starts_on   date not null default current_date,
  ends_on     date,
  notes       text,
  created_at  timestamptz default now(),
  constraint media_rule_days_valid check (weekdays <@ array[1,2,3,4,5,6,7]::smallint[]),
  constraint media_rule_dates_valid check (ends_on is null or ends_on >= starts_on - 1)
);

-- One row per slot that someone has acted on. A slot with no row is simply
-- not done yet. A row on a day the rule does not fall is an extra.
create table if not exists public.media_schedule_ticks (
  id          uuid default uuid_generate_v4() primary key,
  rule_id     uuid not null references public.media_schedule_rules(id) on delete cascade,
  slot_date   date not null,
  state       text not null default 'done' check (state in ('planned','done','skipped')),
  entry_id    uuid references public.media_entries(id) on delete set null,
  note        text,
  done_by     uuid default auth.uid(),
  done_by_email text,
  done_at     timestamptz,
  updated_at  timestamptz default now(),
  unique (rule_id, slot_date)
);
create index if not exists idx_media_ticks_date on public.media_schedule_ticks(slot_date);

-- House settings for the media page (single row).
create table if not exists public.media_prefs (
  id               smallint primary key default 1 check (id = 1),
  trim_enabled     boolean not null default true,
  trim_after_days  integer not null default 14 check (trim_after_days between 1 and 365),
  updated_at       timestamptz default now()
);
insert into public.media_prefs (id) values (1) on conflict (id) do nothing;

alter table public.media_schedule_rules enable row level security;
alter table public.media_schedule_ticks enable row level security;
alter table public.media_prefs          enable row level security;

drop policy if exists "Staff manage media rules" on public.media_schedule_rules;
create policy "Staff manage media rules" on public.media_schedule_rules for all to authenticated
  using (exists (select 1 from public.profiles where id = auth.uid() and approved = true))
  with check (exists (select 1 from public.profiles where id = auth.uid() and approved = true));

drop policy if exists "Staff manage media ticks" on public.media_schedule_ticks;
create policy "Staff manage media ticks" on public.media_schedule_ticks for all to authenticated
  using (exists (select 1 from public.profiles where id = auth.uid() and approved = true))
  with check (exists (select 1 from public.profiles where id = auth.uid() and approved = true));

drop policy if exists "Staff manage media prefs" on public.media_prefs;
create policy "Staff manage media prefs" on public.media_prefs for all to authenticated
  using (exists (select 1 from public.profiles where id = auth.uid() and approved = true))
  with check (exists (select 1 from public.profiles where id = auth.uid() and approved = true));

-- Starting rhythm (Dec 2026). Only seeded when no rules exist yet.
insert into public.media_schedule_rules (brand, channel, task, weekdays, starts_on, notes)
select * from (values
  -- Post lines as revised 3 Dec 2026.
  ('hourglass',  'instagram',  'post',  '{1,3,6}'::smallint[], date '2026-12-03', null),
  ('hourglass',  'tiktok',     'post',  '{2,4}'::smallint[],   date '2026-12-03', null),
  ('hourglass',  'blog',       'post',  '{3}'::smallint[],     date '2026-12-03', null),
  ('hourglass',  'newsletter', 'post',  '{3}'::smallint[],     date '2026-12-03', null),
  ('picturebox', 'instagram',  'post',  '{1,2,4}'::smallint[], date '2026-12-03', null),
  ('picturebox', 'tiktok',     'post',  '{5}'::smallint[],     date '2026-12-03', null),
  ('picturebox', 'blog',       'post',  '{3}'::smallint[],     date '2026-12-03', null),
  ('adire',      'instagram',  'post',  '{1,2,3}'::smallint[], date '2026-12-03', null),
  ('adire',      'tiktok',     'post',  '{5,6}'::smallint[],   date '2026-12-03', null),
  ('adire',      'blog',       'post',  '{4}'::smallint[],     date '2026-12-03', null),
  ('hourglass',  'wordpress',  'check', '{5}'::smallint[],     date '2026-12-01', 'New additions up, sold works marked'),
  ('adire',      'wordpress',  'check', '{5}'::smallint[],     date '2026-12-01', 'New additions up, sold works marked'),
  ('hourglass',  'artsy',      'check', '{5}'::smallint[],     date '2026-12-01', 'New additions up, sold works marked'),
  ('adire',      'artsy',      'check', '{5}'::smallint[],     date '2026-12-01', 'New additions up, sold works marked'),
  ('hourglass',  'youtube',    'post',  '{}'::smallint[],      date '2026-12-01', 'Cadence to be decided')
) v(brand, channel, task, weekdays, starts_on, notes)
where not exists (select 1 from public.media_schedule_rules);

-- ── WEEKLY THEMES AND RESULTS ───────────────────────────────
-- A theme steers a week's content, for one house or all three ('all').
create table if not exists public.media_week_themes (
  id          uuid default uuid_generate_v4() primary key,
  week_start  date not null check (extract(isodow from week_start) = 1),
  brand       text not null default 'all' check (brand in ('all','hourglass','picturebox','adire')),
  theme       text not null,
  brief       text,
  updated_at  timestamptz default now(),
  unique (week_start, brand)
);
alter table public.media_week_themes enable row level security;
drop policy if exists "Staff manage media themes" on public.media_week_themes;
create policy "Staff manage media themes" on public.media_week_themes for all to authenticated
  using (exists (select 1 from public.profiles where id = auth.uid() and approved = true))
  with check (exists (select 1 from public.profiles where id = auth.uid() and approved = true));

-- What a post achieved, logged a few days after it went out.
alter table public.media_schedule_ticks add column if not exists results jsonb;
alter table public.media_schedule_ticks add column if not exists results_at timestamptz;
comment on column public.media_schedule_ticks.results is 'Numbers logged after a post went out: {reach, likes, comments, shares, saves, enquiries} for social; {sent, opens, clicks, enquiries} for newsletters; {views, enquiries} for blogs';
