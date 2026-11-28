-- 004: login com a conta do ChatGPT (Sign in with ChatGPT)
create table public.credenciais_chatgpt (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ext_agent_host_id text not null,
  client_id text, email text, subject text, id_token text, access_token text, refresh_token text,
  expires_at timestamptz, scopes text, saved_at timestamptz,
  updated_at timestamptz not null default now()
);
create table public.oauth_pendentes (
  state text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  verifier text not null, nonce text not null, client_id text not null, redirect_uri text not null,
  created_at timestamptz not null default now()
);
create index on public.oauth_pendentes (user_id);
-- sem políticas: só a função do servidor acessa
alter table public.credenciais_chatgpt enable row level security;
alter table public.oauth_pendentes enable row level security;
alter table public.configuracoes add column provedor text not null default 'api' check (provedor in ('api','chatgpt'));
