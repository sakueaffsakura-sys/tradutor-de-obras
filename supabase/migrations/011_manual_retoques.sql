-- Tradução manual e precisão:
-- retoques  = pinceladas feitas à mão no editor (apagar com o fundo em volta, pintar com uma cor, voltar ao original)
-- manual    = página ajustada à mão: "refazer" e a revisão automática não passam por cima
-- ignorados = trechos com letra que o site achou sem tradução e a IA disse que não precisam (marca d'água,
--             crédito, efeito sonoro quando a obra não traduz): não são procurados de novo
alter table public.paginas add column if not exists retoques jsonb not null default '[]'::jsonb;
alter table public.paginas add column if not exists manual boolean not null default false;
alter table public.paginas add column if not exists ignorados jsonb not null default '[]'::jsonb;
