-- 007: links públicos das páginas traduzidas (JSON im1, im2…) e ligação com o Better Mangá
-- Bucket público: qualquer um abre a imagem pelo link, mas ninguém lista os arquivos.
-- Sem políticas em storage.objects para "publicas": só a função do servidor grava e apaga.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('publicas', 'publicas', true, 20971520, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update set public = true;

-- Cópia pública de cada página (caminho fixo por página; a origem diz de qual versão é a cópia).
alter table public.paginas
  add column if not exists publica_path text,
  add column if not exists publica_origem text;

-- Capa pública e obra correspondente no Better Mangá.
alter table public.obras
  add column if not exists capa_publica text,
  add column if not exists capa_publica_origem text,
  add column if not exists bettermanga_serie uuid,
  add column if not exists bettermanga_slug text,
  add column if not exists bettermanga_em timestamptz;

alter table public.capitulos
  add column if not exists bettermanga_em timestamptz,
  add column if not exists bettermanga_paginas integer;

-- Código de ligação com o Better Mangá (gerado no painel de lá). Só a função do servidor lê.
create table if not exists public.bettermanga_conexoes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  codigo text not null,
  admin text,
  conectado_em timestamptz not null default now()
);
alter table public.bettermanga_conexoes enable row level security;
