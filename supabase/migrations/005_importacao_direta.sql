-- 005: botão "Puxar para o Tradutor" (importação direta do comix.to)
create table public.tokens_importacao (
  token_hash text primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.tokens_importacao enable row level security;
alter table public.capitulos add column fonte_url text;
create unique index if not exists paginas_capitulo_ordem on public.paginas (capitulo_id, ordem);
