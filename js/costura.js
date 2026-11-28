// Balão cortado entre duas páginas (webtoon fatiado em imagens): o site detecta o corte, junta as
// páginas numa tira só para a IA ler o balão inteiro, e cada página guarda a sua parte do balão
// (coordenadas podem passar de 0–100%). Na hora de desenhar, a página é montada junto com a vizinha
// para o balão sair inteiro e igual nas duas.

const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
const tamanho = (img) => ({ w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });

// Trechos claros da linha cercados por traço escuro dos dois lados (a borda de um balão cortado).
function trechosDeBalao(d, w) {
  const s = [];
  let ini = -1;
  for (let x = 0; x <= w; x++) {
    const claro = x < w && lum(d, x * 4) > 200;
    if (claro && ini < 0) ini = x;
    if (!claro && ini >= 0) {
      const fim = x - 1;
      if (fim - ini + 1 >= w * 0.04) {
        const escuro = (a, b) => { for (let k = a; k <= b; k++) if (k >= 0 && k < w && lum(d, k * 4) < 110) return true; return false; };
        if (escuro(ini - 4, ini - 1) && escuro(fim + 1, fim + 4)) s.push([ini, fim]);
      }
      ini = -1;
    }
  }
  return s;
}

/** A página `a` (de cima) e `b` (de baixo) foram cortadas no meio de um balão? */
export function corteEntre(a, b) {
  const W = 480;
  const linha = (img, deBaixo) => {
    const t = tamanho(img);
    const c = document.createElement("canvas");
    c.width = W; c.height = 1;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, deBaixo ? t.h - 1 : 0, t.w, 1, 0, 0, W, 1);
    return ctx.getImageData(0, 0, W, 1).data;
  };
  try {
    const ra = linha(a, true), rb = linha(b, false);
    // as duas bordas precisam continuar uma na outra (tira cortada), não ser páginas diferentes
    let dif = 0;
    for (let x = 0; x < W; x++) dif += Math.abs(lum(ra, x * 4) - lum(rb, x * 4));
    if (dif / W > 24) return false;
    const sa = trechosDeBalao(ra, W), sb = trechosDeBalao(rb, W);
    return sa.some(([a0, a1]) => sb.some(([b0, b1]) => Math.min(a1, b1) - Math.max(a0, b0) > Math.min(a1 - a0, b1 - b0) * 0.5));
  } catch { return false; }
}

/** Empilha as imagens numa tira (todas na largura da imagem `ref`). */
export function empilhar(imgs, ref = 0) {
  const W = tamanho(imgs[ref]).w;
  const alturas = imgs.map((im) => { const t = tamanho(im); return Math.round(t.h * (W / t.w)); });
  const topos = [];
  let H = 0;
  for (const a of alturas) { topos.push(H); H += a; }
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  imgs.forEach((im, k) => ctx.drawImage(im, 0, topos[k], W, alturas[k]));
  return { canvas: c, W, H, topos, alturas };
}

const ID = () => Math.random().toString(36).slice(2, 10);
const CAMPOS_Y = [["y", "h"], ["ty", "th"]];

// Converte as coordenadas verticais de um balão (em %) de uma altura/posição para outra.
function moverY(b, deTopo, deAltura, paraTopo, paraAltura) {
  const n = { ...b };
  for (const [cy, ch] of CAMPOS_Y) {
    if (b[cy] == null) continue;
    const y = deTopo + (b[cy] / 100) * deAltura, h = ((b[ch] || 0) / 100) * deAltura;
    n[cy] = ((y - paraTopo) / paraAltura) * 100;
    n[ch] = (h / paraAltura) * 100;
  }
  if (b.repintura) n.repintura = { ...b.repintura, y: b.repintura.y + (deTopo - paraTopo) };
  return n;
}

/** Balões da tira (em % da tira) -> lista por página (em % de cada página). Balão que passa
 *  por mais de uma página vai para todas, com o mesmo `costura`. */
export function dividirBaloes(baloes, tira) {
  const porPagina = tira.alturas.map(() => []);
  for (const b of baloes) {
    const y0 = (Math.min(b.y, b.ty ?? b.y) / 100) * tira.H;
    const y1 = (Math.max(b.y + b.h, (b.ty ?? b.y) + (b.th || b.h)) / 100) * tira.H;
    const paginas = tira.topos.map((t, k) => k).filter((k) => Math.min(y1, tira.topos[k] + tira.alturas[k]) - Math.max(y0, tira.topos[k]) > 2);
    const lista = paginas.length ? paginas : [Math.max(0, tira.topos.findIndex((t, k) => y0 < t + tira.alturas[k]))];
    const id = lista.length > 1 ? ID() : null;
    for (const k of lista) {
      const n = moverY(b, 0, tira.H, tira.topos[k], tira.alturas[k]);
      if (id) n.costura = id; else delete n.costura;
      porPagina[k].push(n);
    }
  }
  return porPagina;
}

/** Precisa da página de cima / de baixo para desenhar esta página? */
export function precisaVizinhas(baloes) {
  let cima = false, baixo = false;
  for (const b of baloes || []) {
    const y0 = Math.min(b.y, b.ty ?? b.y), y1 = Math.max(b.y + b.h, (b.ty ?? b.y) + (b.th || b.h));
    if (y0 < -0.5) cima = true;
    if (y1 > 100.5) baixo = true;
  }
  return { cima, baixo };
}

/** Monta a página com as vizinhas em volta. Devolve { fonte, topo, altura, baloes } — balões em % do quadro. */
export function montarQuadro(img, baloes, { cima = null, baixo = null } = {}) {
  const lista = [cima, img, baixo].filter(Boolean);
  if (lista.length === 1) return { fonte: img, topo: 0, altura: tamanho(img).h, baloes, simples: true };
  const k = cima ? 1 : 0;
  const tira = empilhar(lista, k);
  const topo = tira.topos[k], altura = tira.alturas[k];
  return { fonte: tira.canvas, topo, altura, baloes: baloes.map((b) => moverY(b, topo, altura, 0, tira.H)), simples: false };
}

/** Recorta do quadro desenhado só a parte da página. */
export function recortarPagina(canvas, quadro) {
  if (quadro.simples) return canvas;
  const c = document.createElement("canvas");
  c.width = canvas.width; c.height = quadro.altura;
  c.getContext("2d").drawImage(canvas, 0, quadro.topo, canvas.width, quadro.altura, 0, 0, canvas.width, quadro.altura);
  c.relatorio = canvas.relatorio;
  return c;
}

/** O mesmo balão visto de outra página (vizinha de cima: deslocamento = -altura dela; de baixo: +altura desta). */
export function paraVizinha(b, alturaDesta, alturaVizinha, vizinhaEmBaixo) {
  return vizinhaEmBaixo ? moverY(b, 0, alturaDesta, alturaDesta, alturaVizinha) : moverY(b, alturaVizinha, alturaDesta, 0, alturaVizinha);
}
