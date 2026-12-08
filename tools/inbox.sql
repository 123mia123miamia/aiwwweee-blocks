-- the inbox of the data center: anyone can add a lesson and read the inbox, nobody can change or delete
create table if not exists public.inbox (
  id bigint generated always as identity primary key,
  qs jsonb not null check (jsonb_typeof(qs) = 'array' and jsonb_array_length(qs) between 1 and 3 and length(qs::text) <= 500),
  dsl text not null check (length(dsl) between 1 and 1500),
  cat text not null default '' check (length(cat) <= 40),
  created_at timestamptz not null default now()
);
alter table public.inbox enable row level security;
drop policy if exists "anyone can add" on public.inbox;
drop policy if exists "anyone can read" on public.inbox;
create policy "anyone can add" on public.inbox for insert to anon with check (true);
create policy "anyone can read" on public.inbox for select to anon using (true);
grant insert, select on public.inbox to anon;
