// Detector local de texto (sem IA), para a tradução não deixar nada para trás e para o modo manual:
// - balaoNoToque: o balão onde você tocou no editor (área de dentro e onde estão as letras)
// - blocosDeTexto: blocos de letras (escuras em fundo claro, ou claras em fundo escuro)
// - textosSemTraducao: blocos de letras que nenhum balão da tradução cobre (balão que a IA esqueceu)
import { fundoDoBalao, inundar, corDominante } from "./balao.js";

const limitar = (v, a, b) => Math.max(a, Math.min(b, v));
const pct = (v, T) => Math.round((v / T) * 10000) / 100;

/** Balão onde você tocou (px,py em pixels da imagem). null = não é um balão de fundo liso. */
export function balaoNoToque(ctx, W, H, px, py) {
  px = Math.round(limitar(px, 0, W - 1)); py = Math.round(limitar(py, 0, H - 1));
  let lado = Math.round(Math.max(220, Math.min(W, H) * 0.4));
  for (let volta = 0; volta < 6; volta++) {
    const R = { x: Math.max(0, px - lado), y: Math.max(0, py - lado) };
    R.w = Math.min(W, px + lado + 1) - R.x; R.h = Math.min(H, py + lado + 1) - R.y;
    const w = R.w, h = R.h, n = w * h;
    const d = ctx.getImageData(R.x, R.y, w, h).data;
    const cx = px - R.x, cy = py - R.y;
    // cor do balão: a que mais aparece perto do toque (a letra é fina, o fundo domina)
    const r0 = 16;
    const perto = { x: Math.max(0, cx - r0), y: Math.max(0, cy - r0) };
    perto.w = Math.min(w, cx + r0 + 1) - perto.x; perto.h = Math.min(h, cy + r0 + 1) - perto.y;
    const { cor, parcela } = corDominante(d, w, perto);
    if (parcela < 0.3) return null; // desenho cheio de detalhe: não é balão liso
    const pode = new Uint8Array(n);
    for (let i = 0; i < n; i++) pode[i] = Math.max(Math.abs(d[i * 4] - cor[0]), Math.abs(d[i * 4 + 1] - cor[1]), Math.abs(d[i * 4 + 2] - cor[2])) <= 46 ? 1 : 0;
    const sementes = [];
    for (let y = Math.max(0, cy - 12); y <= Math.min(h - 1, cy + 12); y++)
      for (let x = Math.max(0, cx - 12); x <= Math.min(w - 1, cx + 12); x++)
        if (pode[y * w + x] && (x - cx) ** 2 + (y - cy) ** 2 <= 144) sementes.push(y * w + x);
    if (!sementes.length) return null;
    // tenta sem fechar frestas e depois fechando frestas maiores, até o balão ficar fechado
    const tentar = (r) => {
      const f = fundoDoBalao(pode, sementes, w, h, r);
      let a = 0;
      for (let i = 0; i < n; i++) if (f[i]) a++;
      const t = { cima: false, baixo: false, esq: false, dir: false };
      for (let x = 0; x < w; x++) { if (f[x]) t.cima = true; if (f[(h - 1) * w + x]) t.baixo = true; }
      for (let y = 0; y < h; y++) { if (f[y * w]) t.esq = true; if (f[y * w + w - 1]) t.dir = true; }
      // encostar na borda da IMAGEM é normal (balão cortado no fim da página); na borda da janela, não
      const dentro = (t.cima && R.y > 0) || (t.baixo && R.y + h < H) || (t.esq && R.x > 0) || (t.dir && R.x + w < W);
      return { f, a, toca: { ...t, dentro } };
    };
    let F = null, toca = null, area0 = 0;
    for (const r of [0, 2, 3.5, 5]) {
      const t = tentar(r);
      if (t.a < 120) continue;
      if (!F || !t.toca.dentro) { F = t.f; toca = t.toca; area0 = t.a; }
      if (!t.toca.dentro) break;
    }
    if (!F) return null;
    // dois balões ligados por uma ponte fina (contorno branco de um efeito sonoro passando pelos dois):
    // fechando as frestas, sobra só o balão tocado
    if (!toca.dentro) {
      const t = tentar(3.5);
      if (!t.toca.dentro && t.a >= area0 * 0.12 && t.a <= area0 * 0.7) { F = t.f; toca = t.toca; }
    }
    if (toca.dentro) {
      const inteira = R.x === 0 && R.y === 0 && R.w === W && R.h === H;
      if (!inteira && n < 9e6) { lado *= 2; continue; }
      return null; // fundo da página sem borda (texto solto): quem chamou procura as letras de outro jeito
    }
    // letras = o que fica cercado pelo fundo do balão
    const naoF = new Uint8Array(n);
    for (let i = 0; i < n; i++) naoF[i] = F[i] ? 0 : 1;
    const bordas = [];
    for (let x = 0; x < w; x++) bordas.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) bordas.push(y * w, y * w + w - 1);
    const fora = inundar(naoF, bordas, w, h);
    let ix0 = w, iy0 = h, ix1 = -1, iy1 = -1, tx0 = w, ty0 = h, tx1 = -1, ty1 = -1, tinta = 0;
    for (let i = 0; i < n; i++) {
      if (!F[i] && fora[i]) continue;
      const x = i % w, y = (i - x) / w;
      if (x < ix0) ix0 = x; if (x > ix1) ix1 = x; if (y < iy0) iy0 = y; if (y > iy1) iy1 = y;
      if (F[i]) continue;
      const v = Math.max(Math.abs(d[i * 4] - cor[0]), Math.abs(d[i * 4 + 1] - cor[1]), Math.abs(d[i * 4 + 2] - cor[2]));
      if (v < 60) continue;
      tinta++;
      if (x < tx0) tx0 = x; if (x > tx1) tx1 = x; if (y < ty0) ty0 = y; if (y > ty1) ty1 = y;
    }
    if (ix1 < 0) return null;
    const area = { x: R.x + ix0, y: R.y + iy0, w: ix1 - ix0 + 1, h: iy1 - iy0 + 1 };
    // balão do tamanho da página (fundo cercado pelos quadros): não é balão
    if (area.w * area.h > W * H * 0.45) return null;
    const texto = tinta >= 12 ? { x: R.x + tx0, y: R.y + ty0, w: tx1 - tx0 + 1, h: ty1 - ty0 + 1 } : null;
    return { area, texto, cor, fechado: !(toca.cima || toca.baixo || toca.esq || toca.dir) };
  }
  return null;
}

// Componentes conectados (8 vizinhos) de uma máscara, com caixa e contagem.
function componentes(m, w, h, maxComp = Infinity) {
  const rot = new Int32Array(w * h).fill(-1);
  const comps = [];
  const pilha = new Int32Array(w * h);
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || rot[s] >= 0) continue;
    const id = comps.length;
    const c = { minx: w, miny: h, maxx: -1, maxy: -1, n: 0 };
    let topo = 0;
    pilha[topo++] = s; rot[s] = id;
    while (topo) {
      const p = pilha[--topo], x = p % w, y = (p - x) / w;
      c.n++;
      if (x < c.minx) c.minx = x; if (x > c.maxx) c.maxx = x; if (y < c.miny) c.miny = y; if (y > c.maxy) c.maxy = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (m[q] && rot[q] < 0) { rot[q] = id; pilha[topo++] = q; }
        }
      }
    }
    comps.push(c);
    if (comps.length > maxComp) break;
  }
  return comps;
}

function uniao(n) {
  const pai = Array.from({ length: n }, (_, i) => i);
  const achar = (i) => { while (pai[i] !== i) { pai[i] = pai[pai[i]]; i = pai[i]; } return i; };
  return { achar, unir: (a, b) => { a = achar(a); b = achar(b); if (a !== b) pai[b] = a; } };
}

// Blocos de letras numa imagem (dados RGBA w x h). inverso = letras claras em fundo escuro.
function blocosNaImagem(d, w, h, inverso) {
  const n = w * h;
  const claro = new Uint8Array(n), tinta = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    const y = (r * 77 + g * 150 + b * 29) >> 8;
    const croma = Math.max(r, g, b) - Math.min(r, g, b);
    // letra escura em fundo claro; ou (inverso) letra clara em fundo bem escuro e sem cor
    if (inverso) { claro[i] = y <= 60 && croma < 45 ? 1 : 0; tinta[i] = y >= 165 ? 1 : 0; }
    else { claro[i] = y >= 185 && croma < 70 ? 1 : 0; tinta[i] = y < 115 ? 1 : 0; }
  }
  const hmin = Math.max(5, Math.round(w * 0.006)), hmax = Math.max(hmin * 3, Math.round(w * 0.075));
  // letras: manchas de tamanho de letra cercadas de fundo claro
  const letras = [];
  for (const c of componentes(tinta, w, h)) {
    const cw = c.maxx - c.minx + 1, ch = c.maxy - c.miny + 1;
    if (ch < hmin || ch > hmax || cw > w * 0.35 || cw / ch > 12) continue;
    const dens = c.n / (cw * ch);
    if (dens < (inverso ? 0.15 : 0.06) || dens > 0.88) continue;
    if (inverso && (cw / ch < 0.15 || cw / ch > 3)) continue;
    // anel 2 px fora da caixa da letra: tem que ser quase todo fundo claro
    let cl = 0, tot = 0;
    const x0 = c.minx - 2, x1 = c.maxx + 2, y0 = c.miny - 2, y1 = c.maxy + 2;
    const conta = (x, y) => { if (x < 0 || y < 0 || x >= w || y >= h) return; tot++; cl += claro[y * w + x]; };
    for (let x = x0; x <= x1; x++) { conta(x, y0); conta(x, y1); }
    for (let y = y0 + 1; y < y1; y++) { conta(x0, y); conta(x1, y); }
    if (!tot || cl / tot < (inverso ? 0.7 : 0.55)) continue;
    letras.push({ ...c, cw, ch, cx: (c.minx + c.maxx) / 2, cy: (c.miny + c.maxy) / 2 });
  }
  if (letras.length < 2) return [];
  // linhas: letras de altura parecida, lado a lado
  letras.sort((a, b) => a.cy - b.cy);
  const U = uniao(letras.length);
  for (let i = 0; i < letras.length; i++) {
    const a = letras[i];
    for (let j = i + 1; j < letras.length; j++) {
      const b = letras[j];
      if (b.cy - a.cy > hmax) break;
      const hm = Math.max(a.ch, b.ch);
      if (hm / Math.min(a.ch, b.ch) > 2.2 || Math.abs(a.cy - b.cy) > hm * 0.6) continue;
      const gap = Math.max(a.minx, b.minx) - Math.min(a.maxx, b.maxx);
      if (gap <= hm * 1.6) U.unir(i, j);
    }
  }
  const grupos = new Map();
  letras.forEach((l, i) => { const k = U.achar(i); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(l); });
  const linhas = [];
  for (const g of grupos.values()) {
    const minx = Math.min(...g.map((l) => l.minx)), maxx = Math.max(...g.map((l) => l.maxx));
    const miny = Math.min(...g.map((l) => l.miny)), maxy = Math.max(...g.map((l) => l.maxy));
    const hl = g.reduce((s, l) => s + l.ch, 0) / g.length;
    if (g.length < 2 && (maxx - minx + 1) / hl < 2.5) continue;
    // letras de uma linha ficam alinhadas em cima ou embaixo (fios de cabelo e hachura não)
    if (g.length >= 3) {
      const alinhadas = (vals) => {
        const ord = [...vals].sort((a, b) => a - b), med = ord[ord.length >> 1];
        return vals.filter((v) => Math.abs(v - med) <= hl * 0.25 + 1).length >= vals.length * 0.6;
      };
      if (!alinhadas(g.map((l) => l.maxy)) && !alinhadas(g.map((l) => l.miny))) continue;
    }
    linhas.push({ minx, maxx, miny, maxy, hl, letras: g.length, alturas: g.map((l) => l.ch) });
  }
  if (!linhas.length) return [];
  // blocos: linhas uma embaixo da outra, encostadas na horizontal
  linhas.sort((a, b) => a.miny - b.miny);
  const V = uniao(linhas.length);
  for (let i = 0; i < linhas.length; i++) {
    const a = linhas[i];
    for (let j = i + 1; j < linhas.length; j++) {
      const b = linhas[j];
      const hm = Math.max(a.hl, b.hl);
      if (b.miny - a.maxy > hm * 1.1) break;
      if (hm / Math.min(a.hl, b.hl) > 1.9) continue;
      const sobre = Math.min(a.maxx, b.maxx) - Math.max(a.minx, b.minx);
      if (sobre < -hm * 0.8) continue;
      V.unir(i, j);
    }
  }
  const porBloco = new Map();
  linhas.forEach((l, i) => { const k = V.achar(i); if (!porBloco.has(k)) porBloco.set(k, []); porBloco.get(k).push(l); });
  const blocos = [];
  for (const g of porBloco.values()) {
    const nLetras = g.reduce((s, l) => s + l.letras, 0);
    if (g.length < 2 && nLetras < (inverso ? 6 : 3)) continue;
    if (inverso && nLetras < 6) continue;
    // letras de verdade têm altura parecida (cabelo, cílios e hachuras variam muito)
    const alts = g.flatMap((l) => l.alturas);
    const media = alts.reduce((s, v) => s + v, 0) / alts.length;
    const cv = Math.sqrt(alts.reduce((s, v) => s + (v - media) ** 2, 0) / alts.length) / media;
    if (cv > (inverso ? 0.3 : 0.45)) continue;
    const minx = Math.min(...g.map((l) => l.minx)), maxx = Math.max(...g.map((l) => l.maxx));
    const miny = Math.min(...g.map((l) => l.miny)), maxy = Math.max(...g.map((l) => l.maxy));
    const hl = g.reduce((s, l) => s + l.hl, 0) / g.length;
    // o bloco tem que estar sobre fundo claro (balão, caixa, fundo branco), não no meio do desenho
    const f = Math.round(hl * (inverso ? 0.6 : 0.3));
    let cl = 0, tot = 0;
    for (let y = Math.max(0, miny - f); y <= Math.min(h - 1, maxy + f); y += 2)
      for (let x = Math.max(0, minx - f); x <= Math.min(w - 1, maxx + f); x += 2) { tot++; cl += claro[y * w + x]; }
    if (!tot || cl / tot < (inverso ? 0.6 : 0.4)) continue;
    blocos.push({ x: minx, y: miny, w: maxx - minx + 1, h: maxy - miny + 1, linhas: g.length, letras: nLetras, alturaLetra: hl, inverso });
  }
  return blocos;
}

/** Blocos de letras da imagem (em pixels). regiao opcional {x,y,w,h} para procurar só num pedaço. */
export function blocosDeTexto(ctx, W, H, regiao = null) {
  const R = regiao
    ? { x: Math.max(0, Math.floor(regiao.x)), y: Math.max(0, Math.floor(regiao.y)) }
    : { x: 0, y: 0 };
  R.w = regiao ? Math.min(W, Math.ceil(regiao.x + regiao.w)) - R.x : W;
  R.h = regiao ? Math.min(H, Math.ceil(regiao.y + regiao.h)) - R.y : H;
  if (R.w < 16 || R.h < 16) return [];
  // página muito grande (tira de webtoon): procura numa cópia menor (até ~4 milhões de pixels)
  const s = Math.min(1, Math.sqrt(4e6 / (R.w * R.h)));
  const w = Math.max(1, Math.round(R.w * s)), h = Math.max(1, Math.round(R.h * s));
  let d;
  if (s === 1) d = ctx.getImageData(R.x, R.y, w, h).data;
  else {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const c2 = c.getContext("2d", { willReadFrequently: true });
    c2.drawImage(ctx.canvas, R.x, R.y, R.w, R.h, 0, 0, w, h);
    d = c2.getImageData(0, 0, w, h).data;
  }
  const lista = [...blocosNaImagem(d, w, h, false), ...blocosNaImagem(d, w, h, true)];
  return lista.map((b) => ({ ...b, x: R.x + b.x / s, y: R.y + b.y / s, w: b.w / s, h: b.h / s, alturaLetra: b.alturaLetra / s }));
}

// caixa em % (x,y,w,h ou tx,ty,tw,th) -> pixels
const emPx = (b, W, H, p = "") => ({ x: (b[p + "x"] / 100) * W, y: (b[p + "y"] / 100) * H, w: (b[p + "w"] / 100) * W, h: (b[p + "h"] / 100) * H });
const dentroDe = (px, py, c) => px >= c.x && px <= c.x + c.w && py >= c.y && py <= c.y + c.h;

/** Fração do bloco (pixels) coberta por alguma das caixas. */
function cobertura(bl, caixas) {
  let dentro = 0, tot = 0;
  for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) {
    const x = bl.x + ((i + 0.5) / 9) * bl.w, y = bl.y + ((j + 0.5) / 9) * bl.h;
    tot++;
    if (caixas.some((c) => dentroDe(x, y, c))) dentro++;
  }
  return dentro / tot;
}

// O bloco está num balão que passa da borda de cima/de baixo da imagem?
function cortadoNaBorda(ctx, W, H, bl) {
  const hl = bl.alturaLetra || bl.h;
  if (bl.y <= 3 || bl.y + bl.h >= H - 3) return true;
  for (const emCima of [true, false]) {
    const dist = emCima ? bl.y : H - (bl.y + bl.h);
    if (dist > hl * 4) continue;
    const y0 = emCima ? 0 : Math.ceil(bl.y + bl.h), y1 = emCima ? Math.floor(bl.y) : H;
    if (y1 - y0 < 1) return true;
    const x0 = Math.max(0, Math.floor(bl.x)), x1 = Math.min(W, Math.ceil(bl.x + bl.w));
    const d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    let fundo = 0, tot = 0;
    for (let i = 0; i < d.length; i += 4) {
      const y = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      tot++; if (bl.inverso ? y <= 60 : y >= 185) fundo++;
    }
    if (tot && fundo / tot >= 0.6) return true;
  }
  return false;
}

/**
 * Blocos de letras que nenhum balão cobre. baloes/ignorados em % da página.
 * Devolve em pixels e em % ({ px:{x,y,w,h}, pct:{x,y,w,h}, ... }).
 */
export function textosSemTraducao(ctx, W, H, baloes = [], ignorados = [], { bordas = false, blocos = null } = {}) {
  return filtrarSemTraducao(blocos || blocosDeTexto(ctx, W, H), ctx, W, H, baloes, ignorados, { bordas });
}

/** Igual a textosSemTraducao, com os blocos já achados (o editor guarda os blocos da página e só refaz a conta). */
export function filtrarSemTraducao(blocos, ctx, W, H, baloes = [], ignorados = [], { bordas = false } = {}) {
  const caixas = [];
  for (const b of baloes) {
    const a = emPx(b, W, H);
    caixas.push({ x: a.x - 6, y: a.y - 6, w: a.w + 12, h: a.h + 12 });
    if (b.tw) {
      const t = emPx(b, W, H, "t");
      const fx = t.w * 0.3 + 6, fy = t.h * 0.3 + 6;
      caixas.push({ x: t.x - fx, y: t.y - fy, w: t.w + fx * 2, h: t.h + fy * 2 });
    }
  }
  const ign = ignorados.map((g) => { const a = emPx(g, W, H); return { x: a.x - a.w * 0.15 - 4, y: a.y - a.h * 0.15 - 4, w: a.w * 1.3 + 8, h: a.h * 1.3 + 8 }; });
  const achados = blocos.filter((bl) => {
    // letras no começo/fim da imagem dentro de um balão que continua até a borda: balão cortado entre
    // páginas (lido junto com a página vizinha)
    if (!bordas && cortadoNaBorda(ctx, W, H, bl)) return false;
    if (cobertura(bl, caixas) >= 0.5) return false;
    if (ign.length && cobertura(bl, ign) >= 0.5) return false;
    return true;
  });
  // blocos que se tocam (escuro em claro e claro em escuro no mesmo lugar): fica o maior
  achados.sort((a, b) => b.w * b.h - a.w * a.h);
  const ficam = [];
  for (const bl of achados) if (!ficam.some((f) => cobertura(bl, [f]) > 0.4)) ficam.push(bl);
  return ficam.map((bl) => ({ ...bl, px: { x: bl.x, y: bl.y, w: bl.w, h: bl.h }, pct: { x: pct(bl.x, W), y: pct(bl.y, H), w: pct(bl.w, W), h: pct(bl.h, H) } }));
}

/** Recorte (data URL) em volta de uma caixa em pixels, com folga, para a IA ler só aquele texto. */
export function recorteEmVolta(img, caixa, { folga = 0.7, minimo = 64, maxLado = 1400 } = {}) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const m = Math.max(minimo, Math.max(caixa.w, caixa.h) * folga);
  const x0 = Math.max(0, Math.floor(caixa.x - m)), y0 = Math.max(0, Math.floor(caixa.y - m));
  const x1 = Math.min(W, Math.ceil(caixa.x + caixa.w + m)), y1 = Math.min(H, Math.ceil(caixa.y + caixa.h + m));
  const s = Math.min(1, maxLado / Math.max(x1 - x0, y1 - y0));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round((x1 - x0) * s)); c.height = Math.max(1, Math.round((y1 - y0) * s));
  c.getContext("2d").drawImage(img, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
  return { url: c.toDataURL("image/jpeg", 0.92), x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
