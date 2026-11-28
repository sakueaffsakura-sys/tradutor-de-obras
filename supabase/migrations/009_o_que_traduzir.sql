-- O que a IA deve traduzir em cada obra (falas, pensamentos e narração: sempre).
alter table public.obras
  add column if not exists traduzir_placas boolean not null default true,   -- placas, telas, cartas, avisos que importam para a história
  add column if not exists traduzir_sfx boolean not null default false;     -- efeitos sonoros (onomatopeias)
