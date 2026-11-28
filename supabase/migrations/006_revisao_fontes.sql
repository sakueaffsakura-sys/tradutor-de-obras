-- 006: revisão das páginas e fonte padrão por obra
alter table public.paginas drop constraint if exists paginas_status_check;
alter table public.paginas add constraint paginas_status_check check (status in ('pendente','traduzindo','traduzida','salva','revisada','atencao','erro'));
alter table public.paginas add column if not exists revisao jsonb;
alter table public.obras add column if not exists fonte text;
