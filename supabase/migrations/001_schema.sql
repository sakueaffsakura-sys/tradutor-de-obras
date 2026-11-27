-- Tradutor de Obras — esquema do banco (Postgres / Supabase)

create table public.obras (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  titulo text not null,
  tipo text not null default 'manhwa' check (tipo in ('manga','manhwa','manhua','comic','outro')),
  idioma_origem text not null default 'auto',
  idioma_destino text not null default 'Português (Brasil)',
  descricao text,
  capa_path text,
  created_at timestamptz not null default now()
);

create table public.capitulos (
  id uuid primary key default gen_random_uuid(),
  obra_id uuid not null references public.obras(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  numero numeric not null,
  titulo text,
  created_at timestamptz not null default now(),
  unique (obra_id, numero)
);

create table public.paginas (
  id uuid primary key default gen_random_uuid(),
  capitulo_id uuid not null references public.capitulos(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  ordem int not null,
  original_path text not null,
  traduzida_path text,
  status text not null default 'pendente' check (status in ('pendente','traduzindo','traduzida','salva','erro')),
  baloes jsonb not null default '[]'::jsonb,
  modelo text,
  erro text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Preferências visíveis ao usuário (modelo escolhido, idioma)
create table public.configuracoes (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  modelo text not null default 'gpt-4o',
  idioma_destino text not null default 'Português (Brasil)',
  updated_at timestamptz not null default now()
);

-- Chave da OpenAI: sem políticas => só a função do servidor (service role) lê/escreve
create table public.chaves_api (
  user_id uuid primary key references auth.users(id) on delete cascade,
  openai_key text not null,
  updated_at timestamptz not null default now()
);

create index on public.obras (user_id);
create index on public.capitulos (obra_id);
create index on public.capitulos (user_id);
create index on public.paginas (capitulo_id, ordem);
create index on public.paginas (user_id);

alter table public.obras enable row level security;
alter table public.capitulos enable row level security;
alter table public.paginas enable row level security;
alter table public.configuracoes enable row level security;
alter table public.chaves_api enable row level security;

create policy "obras do dono" on public.obras for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "capitulos do dono" on public.capitulos for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "paginas do dono" on public.paginas for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "config do dono" on public.configuracoes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Armazenamento das imagens (privado). Caminho: <user_id>/<obra>/<capitulo>/arquivo
insert into storage.buckets (id, name, public) values ('obras', 'obras', false)
on conflict (id) do nothing;

create policy "ler arquivos proprios" on storage.objects for select to authenticated
  using (bucket_id = 'obras' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "enviar arquivos proprios" on storage.objects for insert to authenticated
  with check (bucket_id = 'obras' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "atualizar arquivos proprios" on storage.objects for update to authenticated
  using (bucket_id = 'obras' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "apagar arquivos proprios" on storage.objects for delete to authenticated
  using (bucket_id = 'obras' and (storage.foldername(name))[1] = (select auth.uid())::text);
