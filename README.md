# Tradutor de Obras

Site para traduzir **mangá, manhwa, manhua e comics** com IA da OpenAI (modelo à sua escolha).

**Site no ar:** https://sakueaffsakura-sys.github.io/tradutor-de-obras/

## Como usar
1. **Criar conta** na tela inicial (e-mail + senha).
2. **Conexão IA** → toque em **Continuar com o ChatGPT** e entre com sua conta (Plus/Pro). Depois de permitir, o navegador abre um endereço `http://127.0.0.1:1455/...` que não carrega: copie esse endereço inteiro e cole no site. Pronto: a tradução usa o limite do seu plano, sem chave de API.
   Alternativa: colar uma chave de API (`sk-...`, cobrança separada por uso).
3. **Obras → + Nova obra**: título, tipo, idiomas e glossário de nomes (deixa a tradução consistente).
4. Na obra, **+ Novo capítulo** e envie todas as páginas (ordenadas pelo nome do arquivo).
5. No capítulo, **Traduzir tudo e salvar** — ou abra uma página para revisar: arraste/redimensione os balões, edite o texto e salve.
6. **📖 Ler** mostra o capítulo traduzido. Tudo fica guardado no banco (SQL) e no armazenamento.

## Importar do comix.to
- **Obra:** em *Obras → ⬇ Importar do comix.to*, copie o código do botão e salve como favorito no navegador. Na página da obra no comix.to, toque no favorito: a obra vem com título, capa, sinopse, tipo e idioma.
- **Capítulos:** o comix.to bloqueia servidores (Cloudflare), então as páginas vêm do celular. Baixe os capítulos em CBZ com a extensão *Comix Downloader* (Firefox para Android) e, na obra, use **📦 Importar CBZ/ZIP**. O site lê CBZ, ZIP com vários CBZ dentro, ZIP com pastas por capítulo e imagens soltas; usa o `ComicInfo.xml` para o número do capítulo e pode traduzir tudo em seguida.

## Baixar em ZIP
- No painel do botão de favorito: **⬇ ZIP deste**, **⬇ ZIP este + próximos** ou **⬇ Baixar marcados (ZIP)**.
- Extensão para computador em `extensao/` (pacote pronto em `downloads/comix-zip-extensao.zip`): botão ⬇ flutuante no comix.to que baixa capítulos em ZIP/CBZ com `ComicInfo.xml`.

## Qualidade da tradução
- **Limpeza do texto original** (`js/limpeza.js`): o site encontra as letras de verdade em volta da caixa que a IA indicou (mesmo que ela erre a posição), apaga e **redesenha o fundo** — cor lisa em balões, preenchimento pelos vizinhos sobre desenho.
- **O que traduzir** (em Editar obra): a IA lê a página e só traduz o que o leitor precisa — falas, pensamentos, narração e mensagens sempre; placas e telas só quando importam; efeitos sonoros só se você marcar. Marca d'água, créditos, enfeites, nomes soltos e texto que já está em português ficam como estão. A revisão também desfaz traduções que não eram necessárias.
- **Formato do balão** (`js/balao.js`): o site acha o balão de verdade na imagem (oval, caixa, tela de celular, balão de grito com espinhos), apaga as letras preenchendo com o fundo do próprio balão e escreve a tradução seguindo o formato dele — linhas mais largas no meio, mais curtas nas pontas, sem cortar palavras.
- **Balões grudados e fundo da página**: o formato do balão é procurado a partir do meio do texto, e quando dois balões se encostam cada um fica só com o seu lado — as traduções não se sobrepõem mais e a cor do balão não "vaza" para o fundo. A limpeza apaga só as letras e uma margem fina em volta, sem deixar letra fantasma nem borrar a borda. Quando um balão fica por cima de outro, as letras do de baixo que encostam na borda do de cima também são apagadas; e um efeito sonoro encostado nos dois balões (com contorno branco) não junta os balões nem é apagado por engano.
- **Texto sobre o desenho** (`js/repintura.js`): efeitos sonoros e texto fora de balão são redesenhados pela **IA de imagem da sua conta** (qualidade máxima, só na área das letras). O resultado fica guardado como um remendo e entra na imagem final. Dá para desligar na página do capítulo ("redesenhar a arte com a IA de imagem") e refazer um balão no editor (**🎨 Redesenhar arte**).
- **Raciocínio máximo**: tradução e revisão pedem o maior esforço de raciocínio que o modelo aceita.
- **Texto girado** (`js/texto.js`): quando o texto original está inclinado (efeito sonoro em diagonal, placa torta), a IA informa o ângulo e o site também mede nas próprias letras — a tradução sai girada no mesmo ângulo.
- **Estilo do texto no editor** (🎨 em cada balão): girar (bolinha azul em cima da caixa, botões ±5°/±15°, 📐 medir o ângulo do original), inclinar, curva (texto em arco), alinhamento, negrito, itálico, entrelinha, espaço entre letras, cor do texto, contorno (cor e grossura), sombra, copiar o estilo para os outros balões do mesmo tipo.
- **Atalhos do editor**: ↶/↷ desfazer e refazer (Ctrl+Z / Ctrl+Y), duplicar balão, setas movem a caixa (Shift = mais), `[` e `]` giram (Shift = 15°), Delete remove.
- **Balão cortado entre páginas**: em tiras de webtoon fatiadas em imagens, o site detecta quando um balão foi cortado entre uma página e a próxima (a borda de uma continua na outra, no meio de um balão). Essas páginas vão juntas para a IA (quantas estiverem ligadas em sequência); cada página guarda a sua parte do balão e, na hora de desenhar, é montada com a vizinha — a tradução sai inteira e emendada certinho. Editar o balão numa página atualiza a outra.
- **Fila de capítulos**: "Traduzir tudo", "Revisar tudo" e os botões da obra põem os capítulos numa fila; cada um espera o anterior terminar. A barra embaixo mostra o andamento e quantos estão esperando (☰ abre a fila: passar para a frente, tirar, esvaziar). A fila fica guardada no aparelho; se o site fechar, ela volta parada com ▶ Continuar.
- **Só o capítulo para o Better Mangá**: se a obra já está lá, o capítulo pode ir sozinho quando terminar de traduzir ("enviar ao Better Mangá quando terminar"). No envio manual, o site procura a obra lá pelo nome e títulos alternativos; achando, junta com ela e manda só os capítulos, sem mexer nos dados de lá.
- **Página longa (webtoon)**: páginas muito altas são lidas pela IA em trechos que se sobrepõem (inteira, a imagem seria encolhida e as letras ficariam ilegíveis); o site junta os trechos e tira os textos repetidos.
- **Glossário automático**: a cada página a IA devolve os nomes e termos novos e o site completa o glossário da obra — os nomes ficam iguais em todos os capítulos (dá para desligar em Editar obra).
- **Tarefas longas**: traduzir/revisar em lote mantém a tela do celular acesa, avisa antes de fechar a aba, mostra o andamento em qualquer tela e tem botão **⏹ Parar** (continua de onde parou depois). Página que ficou presa aparece como "Interrompida".
- **Imagens em WebP**: as páginas traduzidas saem em WebP (~40% menores que JPEG), o que gasta menos do tráfego do plano grátis no Better Mangá. O link público de cada página continua o mesmo.
- **Armazenamento** (em Conexões): mostra o espaço usado e apaga os arquivos que nenhuma página usa mais. Apagar capítulo ou obra agora apaga a pasta inteira (originais, traduzidas, remendos e versões antigas).
- **Editor mostra o resultado final**: o que aparece no editor é exatamente a imagem que será salva. Caixa vermelha = algo para conferir (sobrou texto, não coube, tradução igual ao original, letra do idioma original na tradução, termo do glossário não usado). Caixa laranja = texto da página que ficou sem tradução.
- **Tradução à mão** (✍️ Traduzir à mão no capítulo, ou as ferramentas em cima da imagem no editor): **＋ Balão** — toque dentro de um balão e o site acha o formato e as letras sozinho (texto fora de balão: arraste o dedo por cima dele); escreva a tradução, e o texto original se quiser. **✨ IA** em cada balão traduz só aquele balão. Pincéis de retoque: **🧽 Apagar** (preenche com o que está em volta — para sobra de letra ou mancha), **🖌 Pintar** (cor escolhida, 💧 pega a cor da página) e **↩ Original** (traz de volta o que foi apagado sem querer). Desfazer/refazer valem para tudo. Funciona sem conexão com a IA.
- **O que é feito à mão fica**: página em que você mexeu ganha ✍️. "Refazer" pula essas páginas (a não ser que você marque "refazer também as feitas à mão" — e mesmo assim os balões feitos à mão ficam), e a revisão automática não troca o texto deles: só sugere.
- **Texto esquecido pela IA** (`js/detector.js`): depois de cada tradução o site procura sozinho, sem IA, blocos de letras (escuras em fundo claro ou claras em fundo escuro) que nenhum balão cobre. Achando, a IA traduz só aquele recorte; o que ela disser que não precisa (marca d'água, crédito, efeito sonoro quando a obra não traduz) não é procurado de novo. Também roda no começo da revisão.
- **Conferência local**: depois de traduzir, a página fica com ⚠ quando o site vê sozinho algum problema (texto que não coube, tradução bem menor que o original, tradução igual ao original, tradução que parece incompleta, letra coreana/japonesa/chinesa na tradução, nome do glossário trocado, tradução sem texto original embaixo).
- **Correção automática** (ligada por padrão em "Traduzir tudo"): texto que não coube ou ficou bem menor que o original vai para a IA encurtar (só o texto, rápido, no tamanho que cabe — também no editor, botão ✂); tradução que a IA pôs num lugar sem letras é levada para o texto certo; balão repetido sai; balão grande com texto pequeno usa o espaço todo de dentro. Se a página ainda ficar com ⚠, a IA revisa e corrige só ela ("corrigir sozinho as páginas com ⚠").
- **Lote que não para por pouco**: resposta fora do formato, rede ou servidor ocupado repetem sozinhos (com espera); no fim do capítulo as páginas que falharam ganham mais uma chance. Páginas já lidas pela IA e não salvas são aproveitadas. No fim aparece o resumo: quantas páginas ficaram certas, quantas com ⚠ e quantas faltaram.
- **🔍 Revisar** (página, capítulo ou obra inteira): em até 3 rodadas, a IA compara original × traduzida, corrige tradução ruim, manda redesenhar manchas e sobras, ajusta texto que não coube, adiciona texto que faltou — e confere de novo. Nunca cobre o desenho com caixa branca. O que não resolver fica marcado com ⚠.
- **Fontes** (`fonts/` + `js/fontes.js`): fontes de quadrinho guardadas no repositório (Comic Neue, Bangers, Luckiest Guy, Patrick Hand, Kalam, Permanent Marker, Noto Sans — licenças OFL/Apache na pasta). O site só carrega as que a página usa; dá para escolher uma por obra ou por balão, e usar qualquer fonte do Google Fonts (fica no cache do navegador).

## JSON dos links (im1, im2…)

Na página do capítulo (ou da obra, para todos os capítulos), **{ } JSON dos links** publica as páginas traduzidas e gera
`{"im1": "link", "im2": "link", …}`, só com os links, na ordem das páginas. Dá para copiar ou baixar o `.json`
(na obra, também todos num ZIP). Os links ficam no bucket público `publicas`: cada página tem um endereço fixo, e
refazer a tradução troca a imagem sem mudar o endereço (o `?v=` muda para ninguém ver a versão antiga em cache).

## Better Mangá

O Tradutor e o Better Mangá (bettermanga.net) ficam ligados por um código:

1. No Better Mangá, como administrador: **Painel → Tradutor de Obras → Ligar ao Tradutor**. O site abre
   `#/conexao/bm_…` aqui com o código; é só confirmar. (Ou cole o código em **Conexões → Seu site Better Mangá**.)
2. Na página da obra, **🚀 Enviar ao Better Mangá**: a obra vai junto com a capa (ou é juntada com uma obra que já
   está no site) e os capítulos marcados entram um por vez, publicados ou como rascunho.

Lá a ligação fica na RPC `tradutor_envio` (migration `0067_tradutor_obras.sql` do Better Mangá), que aceita só
páginas do armazenamento público deste projeto. **Desligar** aqui também revoga o código lá.

Limite: as imagens são servidas por este projeto Supabase (plano grátis: 5 GB de tráfego por mês).

## Como funciona
- `index.html`, `css/`, `js/` — site estático (GitHub Pages).
- **Supabase** (projeto `tradutor-de-obras`): Postgres com tabelas `obras`, `capitulos`, `paginas`, `configuracoes`, `chaves_api` (RLS: cada usuário só vê o que é dele) + bucket privado `obras` para as imagens.
- `supabase/functions/tradutor` — função do servidor que faz o login oficial “Sign in with ChatGPT” (OAuth com PKCE, tokens guardados só no servidor e renovados sozinhos) ou guarda a chave da OpenAI (nunca volta para o navegador), lista os modelos da sua conta e traduz a página: envia a imagem ao modelo, que devolve posição + texto traduzido de cada balão (com glossário e contexto das páginas anteriores).
- O navegador desenha a tradução por cima da página e salva a imagem final.
- `supabase/migrations/` — SQL do banco.
