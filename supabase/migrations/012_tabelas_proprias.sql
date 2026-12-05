-- 012: o banco do Supabase passou a ser dividido com o MotiScan, que também tem tabelas
-- "obras", "capitulos" e "configuracoes" (com outras colunas). Para os dois não se
-- atrapalharem, as tabelas do Tradutor ganham o prefixo tr_. As que não colidem
-- (chaves_api, credenciais_chatgpt, oauth_pendentes, tokens_importacao, bettermanga_conexoes)
-- continuam com o mesmo nome. Os buckets "obras" (privado) e "publicas" continuam iguais.

create table if not exists public.tr_obras (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  titulo text not null,
  tipo text not null default 'manhwa' check (tipo in ('manga','manhwa','manhua','comic','outro')),
  idioma_origem text not null default 'auto',
  idioma_destino text not null default 'Português (Brasil)',
  descricao text,
  capa_path text,
  glossario text,
  glossario_auto boolean not null default true,
  fonte_url text, capa_url text, titulo_alternativo text, generos text[],
  fonte text,
  traduzir_placas boolean not null default true,
  traduzir_sfx boolean not null default false,
  capa_publica text, capa_publica_origem text,
  bettermanga_serie uuid, bettermanga_slug text, bettermanga_em timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.tr_capitulos (
  id uuid primary key default gen_random_uuid(),
  obra_id uuid not null references public.tr_obras(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  numero numeric not null,
  titulo text,
  fonte_url text,
  bettermanga_em timestamptz,
  bettermanga_paginas integer,
  created_at timestamptz not null default now(),
  unique (obra_id, numero)
);

create table if not exists public.tr_paginas (
  id uuid primary key default gen_random_uuid(),
  capitulo_id uuid not null references public.tr_capitulos(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  ordem int not null,
  original_path text not null,
  traduzida_path text,
  status text not null default 'pendente' check (status in ('pendente','traduzindo','traduzida','salva','revisada','atencao','erro')),
  baloes jsonb not null default '[]'::jsonb,
  revisao jsonb,
  retoques jsonb not null default '[]'::jsonb,
  manual boolean not null default false,
  ignorados jsonb not null default '[]'::jsonb,
  publica_path text, publica_origem text,
  modelo text,
  erro text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tr_configuracoes (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  modelo text not null default 'gpt-4o',
  idioma_destino text not null default 'Português (Brasil)',
  provedor text not null default 'api' check (provedor in ('api','chatgpt')),
  updated_at timestamptz not null default now()
);

-- só a função do servidor (service role) lê/escreve estas: sem políticas
create table if not exists public.chaves_api (
  user_id uuid primary key references auth.users(id) on delete cascade,
  openai_key text not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.credenciais_chatgpt (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ext_agent_host_id text not null,
  client_id text, email text, subject text, id_token text, access_token text, refresh_token text,
  expires_at timestamptz, scopes text, saved_at timestamptz,
  renovando_ate timestamptz, renovar_apos timestamptz,
  desconectado_em timestamptz, desconectado_motivo text,
  updated_at timestamptz not null default now()
);
create table if not exists public.oauth_pendentes (
  state text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  verifier text not null, nonce text not null, client_id text not null, redirect_uri text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.tokens_importacao (
  token_hash text primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.bettermanga_conexoes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  codigo text not null,
  admin text,
  conectado_em timestamptz not null default now()
);

create index if not exists tr_obras_user_idx on public.tr_obras (user_id);
create index if not exists tr_obras_fonte_idx on public.tr_obras (user_id, fonte_url);
create index if not exists tr_capitulos_obra_idx on public.tr_capitulos (obra_id);
create index if not exists tr_capitulos_user_idx on public.tr_capitulos (user_id);
create unique index if not exists tr_paginas_capitulo_ordem on public.tr_paginas (capitulo_id, ordem);
create index if not exists tr_paginas_user_idx on public.tr_paginas (user_id);
create index if not exists oauth_pendentes_user_idx on public.oauth_pendentes (user_id);

alter table public.tr_obras enable row level security;
alter table public.tr_capitulos enable row level security;
alter table public.tr_paginas enable row level security;
alter table public.tr_configuracoes enable row level security;
alter table public.chaves_api enable row level security;
alter table public.credenciais_chatgpt enable row level security;
alter table public.oauth_pendentes enable row level security;
alter table public.tokens_importacao enable row level security;
alter table public.bettermanga_conexoes enable row level security;

drop policy if exists "obras do dono" on public.tr_obras;
create policy "obras do dono" on public.tr_obras for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "capitulos do dono" on public.tr_capitulos;
create policy "capitulos do dono" on public.tr_capitulos for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "paginas do dono" on public.tr_paginas;
create policy "paginas do dono" on public.tr_paginas for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "config do dono" on public.tr_configuracoes;
create policy "config do dono" on public.tr_configuracoes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- tabelas só do servidor: nem anon nem authenticated mexem
revoke all on public.chaves_api, public.credenciais_chatgpt, public.oauth_pendentes, public.tokens_importacao, public.bettermanga_conexoes from anon, authenticated;
revoke all on public.tr_obras, public.tr_capitulos, public.tr_paginas, public.tr_configuracoes from anon;

-- trava da renovação do login do ChatGPT: só UMA chamada renova o token por vez
-- (o refresh token muda a cada renovação; duas ao mesmo tempo derrubavam a conexão)
create or replace function public.tdo_travar_renovacao(p_user uuid, p_refresh text, p_segundos integer default 25)
 returns boolean language plpgsql security definer set search_path to 'public'
as $function$
declare n integer;
begin
  update public.credenciais_chatgpt
     set renovando_ate = now() + make_interval(secs => greatest(p_segundos, 5))
   where user_id = p_user and refresh_token = p_refresh and (renovando_ate is null or renovando_ate < now());
  get diagnostics n = row_count;
  return n > 0;
end $function$;
revoke all on function public.tdo_travar_renovacao(uuid, text, integer) from public, anon, authenticated;
