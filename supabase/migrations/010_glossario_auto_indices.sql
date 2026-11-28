-- Glossário automático: a IA devolve nomes/termos novos e o site junta no glossário da obra.
alter table public.obras add column if not exists glossario_auto boolean not null default true;
-- índice repetido (o índice único paginas_capitulo_ordem já cobre capitulo_id + ordem)
drop index if exists public.paginas_capitulo_id_ordem_idx;
