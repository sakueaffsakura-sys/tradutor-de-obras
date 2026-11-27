
-- 003: origem externa da obra (comix.to)
alter table public.obras add column fonte_url text, add column capa_url text, add column titulo_alternativo text, add column generos text[];
create index on public.obras (user_id, fonte_url);
