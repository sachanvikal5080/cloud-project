create table if not exists public.scenarios (
  id uuid primary key,
  slug text not null unique check (slug ~ '^[a-f0-9]{12}$'),
  name text not null check (char_length(name) between 1 and 80),
  payload jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.scenarios enable row level security;

-- The server accesses this table with a Supabase secret key (or legacy service_role key), which bypasses RLS.
-- Do not add the secret/service_role key to browser code or source control.
-- No anon policies are created, so browsers cannot read or write this table directly.

create index if not exists scenarios_created_at_idx on public.scenarios (created_at desc);
