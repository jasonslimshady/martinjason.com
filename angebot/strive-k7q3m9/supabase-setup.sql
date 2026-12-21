-- Annahmen und Aufrufe der interaktiven Angebote
create table if not exists public.quote_acceptances (
  id uuid primary key default gen_random_uuid(),
  quote_ref text not null,
  selection jsonb not null,
  total_once numeric not null,
  total_quarter numeric not null default 0,
  name text not null,
  role text,
  email text not null,
  user_agent text,
  accepted_at timestamptz not null default now()
);
create table if not exists public.quote_views (
  id uuid primary key default gen_random_uuid(),
  quote_ref text not null,
  user_agent text,
  viewed_at timestamptz not null default now()
);
alter table public.quote_acceptances enable row level security;
alter table public.quote_views enable row level security;
create policy "public insert acceptances" on public.quote_acceptances
  for insert to anon with check (char_length(quote_ref) < 40 and char_length(email) < 200);
create policy "public insert views" on public.quote_views
  for insert to anon with check (char_length(quote_ref) < 40);
create policy "Owner only" on public.quote_acceptances
  for all to authenticated using (auth.jwt()->>'email' = 'jasonmartinde@gmail.com')
  with check (auth.jwt()->>'email' = 'jasonmartinde@gmail.com');
create policy "Owner only" on public.quote_views
  for all to authenticated using (auth.jwt()->>'email' = 'jasonmartinde@gmail.com')
  with check (auth.jwt()->>'email' = 'jasonmartinde@gmail.com');
