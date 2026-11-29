// Análise do balão pela própria imagem (a IA erra as posições):
// - acha a cor do fundo do balão e o interior dele (região dessa cor + as letras, que ficam como "buracos");
// - balão "liso" = fundo de cor única (balão, caixa de narração, tela de celular);
// - fora disso o texto está sobre o desenho ("arte"): aí só a IA de imagem redesenha bem.
// Também faz o texto caber no FORMATO do balão (linhas mais largas no meio, mais curtas nas pontas).

const limitar = (v, a, b) => Math.max(a, Math.min(b, v));

function corDominante(d, w, caixa) {
  const contagem = new Map();
  let total = 0;
  for (let y = caixa.y; y < caixa.y + caixa.h; y++) for (let x = caixa.x; x < caixa.x + caixa.w; x++) {
    const i = (y * w + x) * 4;
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    contagem.set(k, (contagem.get(k) || 0) + 1);
    total++;
  }
  let melhor = 0, chave = 0;
  for (const [k, c] of contagem) if (c > melhor) { melhor = c; chave = k; }
  let r = 0, g = 0, b = 0, q = 0;
  for (let y = caixa.y; y < caixa.y + caixa.h; y++) for (let x = caixa.x; x < caixa.x + caixa.w; x++) {
    const i = (y * w + x) * 4;
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    if (k === chave) { r += d[i]; g += d[i + 1]; b += d[i + 2]; q++; }
  }
  return { cor: q ? [r / q, g / q, b / q].map(Math.round) : [255, 255, 255], parcela: total ? melhor / total : 0 };
}

// Preenche (4 vizinhos) a partir das sementes, só por pixels marcados em `pode`.
function inundar(pode, sementes, w, h) {
  const mark = new Uint8Array(w * h);
  const fila = new Int32Array(w * h);
  let ini = 0, fim = 0;
  for (const s of sementes) if (pode[s] && !mark[s]) { mark[s] = 1; fila[fim++] = s; }
  while (ini < fim) {
    const p = fila[ini++];
    const x = p % w;
    if (x > 0 && pode[p - 1] && !mark[p - 1]) { mark[p - 1] = 1; fila[fim++] = p - 1; }
    if (x < w - 1 && pode[p + 1] && !mark[p + 1]) { mark[p + 1] = 1; fila[fim++] = p + 1; }
    if (p >= w && pode[p - w] && !mark[p - w]) { mark[p - w] = 1; fila[fim++] = p - w; }
    if (p < w * (h - 1) && pode[p + w] && !mark[p + w]) { mark[p + w] = 1; fila[fim++] = p + w; }
  }
  return mark;
}

// Distância (chanfro 3-4, em pixels) de cada pixel marcado até o pixel não marcado mais perto.
function distancia(mask, w, h) {
  const n = w * h, D = new Float32Array(n);
  for (let i = 0; i < n; i++) D[i] = mask[i] ? 1e9 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!D[i]) continue;
    let v = D[i];
    if (x > 0) v = Math.min(v, D[i - 1] + 3);
    if (y > 0) { v = Math.min(v, D[i - w] + 3); if (x > 0) v = Math.min(v, D[i - w - 1] + 4); if (x < w - 1) v = Math.min(v, D[i - w + 1] + 4); }
    D[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; if (!D[i]) continue;
    let v = D[i];
    if (x < w - 1) v = Math.min(v, D[i + 1] + 3);
    if (y < h - 1) { v = Math.min(v, D[i + w] + 3); if (x < w - 1) v = Math.min(v, D[i + w + 1] + 4); if (x > 0) v = Math.min(v, D[i + w - 1] + 4); }
    D[i] = v;
  }
  for (let i = 0; i < n; i++) D[i] /= 3;
  return D;
}

// Fundo do balão a partir das sementes. Com r > 0, frestas mais finas que 2r na borda (espinhos de balão
// de grito, traço falhado) não deixam o preenchimento vazar para fora.
function fundoDoBalao(pode, sementes, w, h, r) {
  if (!r) return inundar(pode, sementes, w, h);
  const D = distancia(pode, w, h);
  const podeE = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) podeE[i] = D[i] > r ? 1 : 0;
  const nucleo = inundar(podeE, sementes, w, h);
  const naoNucleo = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) naoNucleo[i] = nucleo[i] ? 0 : 1;
  const Dn = distancia(naoNucleo, w, h);
  const F = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) F[i] = pode[i] && Dn[i] <= r + 0.5 ? 1 : 0;
  return F;
}

// Separa o balão de outro "corpo" ligado a ele só por uma ponte fina (contorno branco de um efeito sonoro
// encostado em dois balões, traço da borda falhado). Corpo = parte do fundo a mais de r px da borda.
// Fica: o corpo ligado ao texto deste balão + as partes finas que só encostam nele (folga estreita entre
// a letra e a borda, pontas de espinho). Sai: o outro corpo e as pontes que levam até ele.
function semPontes(F, sementes, cx, cy, w, h, r, centros = []) {
  const n = w * h;
  const D = distancia(F, w, h);
  const E = new Uint8Array(n);
  let tem = false;
  for (let i = 0; i < n; i++) if (D[i] > r) { E[i] = 1; tem = true; }
  if (!tem) return F;
  // pedaços do corpo: os pequenos (espaços entre as letras) não contam como "outro corpo"
  const comp = new Int32Array(n).fill(-1), tam = [], perto = [], borda = [], fila = new Int32Array(n);
  let total = 0;
  for (let s = 0; s < n; s++) {
    if (!E[s] || comp[s] >= 0) continue;
    const id = tam.length;
    let ini2 = 0, fim = 0, md = Infinity, nb = false;
    comp[s] = id; fila[fim++] = s;
    while (ini2 < fim) {
      const p = fila[ini2++], x = p % w, y = (p - x) / w;
      const dd = (x - cx) ** 2 + (y - cy) ** 2; if (dd < md) md = dd;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) nb = true;
      if (x > 0 && E[p - 1] && comp[p - 1] < 0) { comp[p - 1] = id; fila[fim++] = p - 1; }
      if (x < w - 1 && E[p + 1] && comp[p + 1] < 0) { comp[p + 1] = id; fila[fim++] = p + 1; }
      if (p >= w && E[p - w] && comp[p - w] < 0) { comp[p - w] = id; fila[fim++] = p - w; }
      if (p < n - w && E[p + w] && comp[p + w] < 0) { comp[p + w] = id; fila[fim++] = p + w; }
    }
    tam.push(fim); perto.push(md); borda.push(nb); total += fim;
  }
  const maior = Math.max(...tam);
  const grande = tam.map((t) => t >= Math.max(150, maior * 0.08));
  // meu corpo: o grande com mais sementes; sem semente nele, o grande mais perto do centro do texto
  const votos = new Map();
  for (const s of sementes) if (E[s] && grande[comp[s]]) votos.set(comp[s], (votos.get(comp[s]) || 0) + 1);
  let meu = -1, mv = 0;
  for (const [k, v] of votos) if (v > mv) { mv = v; meu = k; }
  if (meu < 0) { let md = Infinity; tam.forEach((t, k) => { if (grande[k] && perto[k] < md) { md = perto[k]; meu = k; } }); }
  // só conta como outro corpo o que é de outro balão (tem o texto dele) ou o fundo da página (vai até a borda
  // da janela enquanto o meu não vai) — um balão dividido pelas próprias linhas de texto continua inteiro
  const deOutro = new Set();
  for (const c of centros) {
    // o centro do texto costuma cair numa letra: vale o pedaço de corpo mais perto dele
    const x0 = c % w, y0 = (c - x0) / w;
    let k = -1, md = Infinity;
    for (let y = Math.max(0, y0 - 40); y <= Math.min(h - 1, y0 + 40); y++) for (let x = Math.max(0, x0 - 40); x <= Math.min(w - 1, x0 + 40); x++) {
      const q = comp[y * w + x]; if (q < 0 || !grande[q]) continue;
      const dd = (x - x0) ** 2 + (y - y0) ** 2; if (dd < md) { md = dd; k = q; }
    }
    if (k >= 0 && k !== meu) deOutro.add(k);
  }
  if (meu >= 0 && !borda[meu]) tam.forEach((t, k) => { if (k !== meu && grande[k] && borda[k]) deOutro.add(k); });
  let outro = false;
  const C = new Uint8Array(n);
  const naoC = new Uint8Array(n), naoO = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const k = comp[i];
    const ehOutro = deOutro.has(k);
    C[i] = k >= 0 && k === meu ? 1 : 0;
    naoC[i] = C[i] ? 0 : 1; naoO[i] = ehOutro ? 0 : 1;
    if (ehOutro) outro = true;
  }
  if (!outro) return F;
  const Dc = distancia(naoC, w, h), Do = distancia(naoO, w, h);
  // 0 = fora, 1 = perto do meu corpo, 2 = perto do outro corpo, 3 = parte fina (ainda não decidida)
  const rot = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (F[i]) rot[i] = Dc[i] <= r + 0.5 ? 1 : Do[i] <= r + 0.5 ? 2 : 3;
  // partes finas: ficam com o corpo mais perto POR DENTRO delas (a ponte é dividida no meio do caminho)
  const bfs = (alvo) => {
    const dist = new Int32Array(n).fill(1 << 30), fila = new Int32Array(n);
    let ini2 = 0, fim = 0;
    for (let p = 0; p < n; p++) {
      if (rot[p] !== 3) continue;
      const x = p % w;
      if ((x > 0 && rot[p - 1] === alvo) || (x < w - 1 && rot[p + 1] === alvo) || (p >= w && rot[p - w] === alvo) || (p < n - w && rot[p + w] === alvo)) { dist[p] = 1; fila[fim++] = p; }
    }
    while (ini2 < fim) {
      const p = fila[ini2++], x = p % w, d = dist[p] + 1;
      if (x > 0 && rot[p - 1] === 3 && dist[p - 1] > d) { dist[p - 1] = d; fila[fim++] = p - 1; }
      if (x < w - 1 && rot[p + 1] === 3 && dist[p + 1] > d) { dist[p + 1] = d; fila[fim++] = p + 1; }
      if (p >= w && rot[p - w] === 3 && dist[p - w] > d) { dist[p - w] = d; fila[fim++] = p - w; }
      if (p < n - w && rot[p + w] === 3 && dist[p + w] > d) { dist[p + w] = d; fila[fim++] = p + w; }
    }
    return dist;
  };
  const dMeu = bfs(1), dOutro = bfs(2);
  const G = new Uint8Array(n);
  for (let i = 0; i < n; i++) G[i] = rot[i] === 1 || (rot[i] === 3 && dMeu[i] <= dOutro[i] && dMeu[i] < 1 << 30) ? 1 : 0;
  // partes finas ligadas ao outro corpo (pontes): letra cercada por elas não é deste balão
  const ponte = new Uint8Array(n), visto = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (rot[s] !== 3 || visto[s]) continue;
    let ini2 = 0, fim = 0, liga = false;
    visto[s] = 1; fila[fim++] = s;
    while (ini2 < fim) {
      const p = fila[ini2++], x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < n - w ? p + w : -1]) {
        if (q < 0) continue;
        if (rot[q] === 2) liga = true;
        else if (rot[q] === 3 && !visto[q]) { visto[q] = 1; fila[fim++] = q; }
      }
    }
    if (liga) for (let k = 0; k < fim; k++) ponte[fila[k]] = 1;
  }
  // casco = envoltória convexa do meu corpo (o balão é quase sempre convexo): o pedaço dele escondido atrás do
  // outro balão fica dentro; o que está do outro lado da borda dele (efeito sonoro, outro balão) fica fora
  const pts = [];
  for (let y = 0; y < h; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < w; x++) if (rot[y * w + x] === 1) { if (a < 0) a = x; b = x; }
    if (a >= 0) pts.push([a, y], [b, y]);
  }
  const casco = new Uint8Array(n);
  if (pts.length >= 3) {
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const lo = [], hi = [];
    for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let k = pts.length - 1; k >= 0; k--) { const p = pts[k]; while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
    const poli = lo.slice(0, -1).concat(hi.slice(0, -1));
    for (let y = 0; y < h; y++) {
      let xl = Infinity, xr = -Infinity;
      for (let k = 0; k < poli.length; k++) {
        const [x1, y1] = poli[k], [x2, y2] = poli[(k + 1) % poli.length];
        if ((y < Math.min(y1, y2)) || (y > Math.max(y1, y2))) continue;
        if (y1 === y2) { xl = Math.min(xl, x1, x2); xr = Math.max(xr, x1, x2); continue; }
        const x = x1 + ((y - y1) * (x2 - x1)) / (y2 - y1);
        xl = Math.min(xl, x); xr = Math.max(xr, x);
      }
      for (let x = Math.max(0, Math.ceil(xl + 2)); x <= Math.min(w - 1, Math.floor(xr - 2)); x++) casco[y * w + x] = 1;
    }
  }
  G.ponte = ponte; G.perto = rot; G.casco = casco;
  return G;
}

/**
 * txt e area em pixels {x,y,w,h}. Devolve null (não deu para analisar) ou:
 * { liso, fechado, cor, R, interior, buracos, caixaInterior, caixaTexto, forma }
 */
// outros = caixas de texto (em pixels) dos outros balões da página: balões grudados (dois balões ligados,
// sem traço entre eles) viram uma região só; cada um fica com a parte mais perto do próprio texto.
export function analisarBalao(ctx, W, H, txt, area, outros = []) {
  // janela em volta do texto; se o balão passar da janela, aumenta (balão grande com texto pequeno)
  let primeiro = null;
  for (const fator of [0.9, 2.2, 4.5]) {
    const r = analisarJanela(ctx, W, H, txt, area, fator, outros);
    if (!r || !r.liso || r.fechado) return r && !r.liso && primeiro ? primeiro : r;
    primeiro = primeiro || r;
    const R = r.R;
    if (R.x <= 0 && R.y <= 0 && R.x + R.w >= W && R.y + R.h >= H) break;
    if (R.w * R.h > 2_500_000) break;
  }
  return primeiro;
}

function analisarJanela(ctx, W, H, txt, area, fator, outros) {
  const ux = Math.min(txt.x, area.x), uy = Math.min(txt.y, area.y);
  const uw = Math.max(txt.x + txt.w, area.x + area.w) - ux, uh = Math.max(txt.y + txt.h, area.y + area.h) - uy;
  const m = Math.max(40, Math.max(uw, uh) * fator);
  const R = { x: Math.floor(limitar(ux - m, 0, W - 1)), y: Math.floor(limitar(uy - m, 0, H - 1)) };
  R.w = Math.ceil(limitar(ux + uw + m, 1, W)) - R.x;
  R.h = Math.ceil(limitar(uy + uh + m, 1, H)) - R.y;
  if (R.w < 8 || R.h < 8) return null;
  const w = R.w, h = R.h, n = w * h;
  const d = ctx.getImageData(R.x, R.y, w, h).data;
  const tc = {
    x: Math.floor(limitar(txt.x - R.x, 0, w - 1)), y: Math.floor(limitar(txt.y - R.y, 0, h - 1)),
  };
  tc.w = Math.max(1, Math.min(w - tc.x, Math.ceil(txt.w))); tc.h = Math.max(1, Math.min(h - tc.y, Math.ceil(txt.h)));
  const { cor, parcela } = corDominante(d, w, tc);
  const base = { liso: false, fechado: false, cor, parcela, R };
  if (parcela < 0.3) return base;

  const tol = 46;
  const pode = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.max(Math.abs(d[i * 4] - cor[0]), Math.abs(d[i * 4 + 1] - cor[1]), Math.abs(d[i * 4 + 2] - cor[2]));
    pode[i] = v <= tol ? 1 : 0;
  }
  // sementes só no MEIO do texto: a caixa da IA costuma passar da borda do balão, e semente fora
  // dele faria o "fundo do balão" vazar para o fundo da página
  const sementes = [];
  const cx = tc.x + tc.w / 2, cy = tc.y + tc.h / 2, raio = Math.max(4, Math.min(tc.w, tc.h) * 0.2);
  for (let y = Math.max(0, Math.floor(cy - raio)); y <= Math.min(h - 1, Math.ceil(cy + raio)); y++)
    for (let x = Math.max(0, Math.floor(cx - raio)); x <= Math.min(w - 1, Math.ceil(cx + raio)); x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= raio * raio) sementes.push(y * w + x);
  // tenta sem fechar frestas e depois fechando frestas cada vez maiores, até o balão ficar fechado
  let F = null, areaF = 0, bordaF = 0;
  for (const r of [0, 2, 3.5, 5]) {
    const f = fundoDoBalao(pode, sementes, w, h, r);
    let a = 0, b = 0;
    for (let i = 0; i < n; i++) if (f[i]) a++;
    for (let x = 0; x < w; x++) b += f[x] + f[(h - 1) * w + x];
    for (let y = 0; y < h; y++) b += f[y * w] + f[y * w + w - 1];
    if (a < tc.w * tc.h * 0.35) continue;
    if (!F || b === 0) { F = f; areaF = a; bordaF = b; }
    if (b === 0) break;
  }
  if (!F) return base;
  let Forig = F;
  {
    const centros = (outros || []).map((o) => {
      const ox = Math.round(o.x - R.x + o.w / 2), oy = Math.round(o.y - R.y + o.h / 2);
      return ox >= 0 && oy >= 0 && ox < w && oy < h ? oy * w + ox : -1;
    }).filter((i) => i >= 0);
    Forig = F;
    const G = semPontes(F, sementes, cx, cy, w, h, 4, centros);
    if (G !== F) {
      let a = 0, b = 0;
      for (let i = 0; i < n; i++) if (G[i]) a++;
      for (let x = 0; x < w; x++) b += G[x] + G[(h - 1) * w + x];
      for (let y = 0; y < h; y++) b += G[y * w] + G[y * w + w - 1];
      if (a >= tc.w * tc.h * 0.35) { F = G; areaF = a; bordaF = b; }
    }
  }
  // fundo de verdade em volta das letras? (contorno branco de efeito sonoro é só uma faixa fina: aí é arte)
  {
    const D = distancia(F, w, h); // distância de cada pixel de fundo até a coisa mais perto que não é fundo
    let longe = 0;
    for (let i = 0; i < n; i++) if (D[i] >= 6) longe++;
    if (longe < areaF * 0.25) return base;
  }

  // fora = o que não é fundo e alcança a borda da janela; buracos = letras cercadas pelo fundo
  const naoF = new Uint8Array(n);
  for (let i = 0; i < n; i++) naoF[i] = F[i] ? 0 : 1;
  const bordas = [];
  for (let x = 0; x < w; x++) bordas.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) bordas.push(y * w, y * w + w - 1);
  const fora = inundar(naoF, bordas, w, h);
  // balões grudados: os textos de outros balões que caem nesta região dividem a região com este
  const meu = { x: txt.x - R.x, y: txt.y - R.y, w: txt.w, h: txt.h };
  const vizinhos = (outros || []).map((o) => ({ x: o.x - R.x, y: o.y - R.y, w: o.w, h: o.h })).filter((o) => {
    const ox = Math.round(o.x + o.w / 2), oy = Math.round(o.y + o.h / 2);
    if (ox < 0 || oy < 0 || ox >= w || oy >= h) return false;
    const i = oy * w + ox;
    const mesmo = Math.abs(o.x - meu.x) < 2 && Math.abs(o.y - meu.y) < 2 && Math.abs(o.w - meu.w) < 2 && Math.abs(o.h - meu.h) < 2;
    return !mesmo && (F[i] || (!F[i] && !fora[i]));
  });
  const distRet = (x, y, r) => { const dx = Math.max(r.x - x, 0, x - (r.x + r.w)), dy = Math.max(r.y - y, 0, y - (r.y + r.h)); return dx * dx + dy * dy; };
  const meuLado = vizinhos.length ? (i) => {
    const x = i % w, y = (i - x) / w, d = distRet(x, y, meu);
    for (const o of vizinhos) if (distRet(x, y, o) < d) return false;
    return true;
  } : () => true;
  const buracos = new Uint8Array(n);
  const interior = new Uint8Array(n);
  let bx0 = w, by0 = h, bx1 = -1, by1 = -1, nb = 0;
  let ix0 = w, iy0 = h, ix1 = -1, iy1 = -1;
  for (let i = 0; i < n; i++) {
    if ((F[i] || !fora[i]) && !meuLado(i)) continue;
    if (!F[i] && !fora[i]) {
      buracos[i] = 1; nb++;
      const x = i % w, y = (i - x) / w;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
    }
    if (F[i] || buracos[i]) {
      interior[i] = 1;
      const x = i % w, y = (i - x) / w;
      if (x < ix0) ix0 = x; if (x > ix1) ix1 = x; if (y < iy0) iy0 = y; if (y > iy1) iy1 = y;
    }
  }
  // depois de cortar uma ponte: letra cercada só pela ponte (letra do efeito sonoro, cercada pelo contorno
  // branco dele) não é deste balão — fica como está
  if (F.ponte && nb) {
    const ponte = F.ponte, fila = new Int32Array(n), visto = new Uint8Array(n);
    for (let s = 0; s < n; s++) {
      if (!buracos[s] || visto[s]) continue;
      let ini2 = 0, fim = 0, bom = 0, ruim = 0;
      visto[s] = 1; fila[fim++] = s;
      while (ini2 < fim) {
        const p = fila[ini2++], x = p % w;
        for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < n - w ? p + w : -1]) {
          if (q < 0) continue;
          if (buracos[q]) { if (!visto[q]) { visto[q] = 1; fila[fim++] = q; } }
          else if (F[q]) { if (ponte[q]) ruim++; else if (F.perto[q] === 1) bom++; }
        }
      }
      let dentro = 0;
      for (let k = 0; k < fim; k++) if (F.casco[fila[k]]) dentro++;
      if (ruim > (bom + ruim) * 0.25 || dentro < fim * 0.5) for (let k = 0; k < fim; k++) { buracos[fila[k]] = 0; interior[fila[k]] = 0; nb--; }
    }
    if (nb) {
      bx0 = w; by0 = h; bx1 = -1; by1 = -1;
      for (let i = 0; i < n; i++) if (buracos[i]) { const x = i % w, y = (i - x) / w; if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
    }
  }
  // pedaços de letra presos na borda de OUTRO balão que passa por cima do texto (só quando havia outro balão
  // grudado): letra escura perto do meu fundo e longe do fundo do outro (a borda dele fica)
  if (nb && Forig !== F) {
    const outroB = new Uint8Array(n);
    for (let i = 0; i < n; i++) outroB[i] = Forig[i] && !F[i] ? 0 : 1;
    const Dow = distancia(outroB, w, h); // distância até o fundo do outro balão
    const naoFm = new Uint8Array(n); // meu fundo sem as pontes (o contorno branco do efeito sonoro não conta)
    for (let i = 0; i < n; i++) naoFm[i] = F[i] && !F.ponte[i] ? 0 : 1;
    const Df = distancia(naoFm, w, h);   // distância até o meu fundo
    const naoB = new Uint8Array(n);
    for (let i = 0; i < n; i++) naoB[i] = buracos[i] ? 0 : 1;
    const Db = distancia(naoB, w, h);
    // borda em comum: traço com o meu fundo de um lado e o do outro balão do outro (o outro está por cima)
    const naoSh = new Uint8Array(n);
    for (let i = 0; i < n; i++) naoSh[i] = !F[i] && Df[i] <= 6 && Dow[i] <= 6 ? 0 : 1;
    const Dsh = distancia(naoSh, w, h);
    const mg = Math.max(12, Math.min(tc.w, tc.h) * 0.15);
    const X0 = Math.min(tc.x, bx0) - mg, Y0 = Math.min(tc.y, by0) - mg;
    const X1 = Math.max(tc.x + tc.w, bx1) + mg, Y1 = Math.max(tc.y + tc.h, by1) + mg;
    for (let i = 0; i < n; i++) {
      if (F[i] || buracos[i] || pode[i] || Df[i] > 6 || Dow[i] <= 5 || Db[i] > 40 || Dsh[i] > 20 || !F.casco[i]) continue;
      const x = i % w, y = (i - x) / w;
      if (x < X0 || x > X1 || y < Y0 || y > Y1 || x === 0 || y === 0 || x === w - 1 || y === h - 1 || !meuLado(i)) continue;
      buracos[i] = 1; interior[i] = 1; nb++;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
      if (x < ix0) ix0 = x; if (x > ix1) ix1 = x; if (y < iy0) iy0 = y; if (y > iy1) iy1 = y;
    }
  }
  // caixa do texto: só as letras de verdade (ilhas da cor do balão, como o miolo de um "O" isolado, não contam)
  if (nb) {
    let ax0 = w, ay0 = h, ax1 = -1, ay1 = -1;
    for (let i = 0; i < n; i++) if (buracos[i] && !pode[i]) { const x = i % w, y = (i - x) / w; if (x < ax0) ax0 = x; if (x > ax1) ax1 = x; if (y < ay0) ay0 = y; if (y > ay1) ay1 = y; }
    if (ax1 >= 0) { bx0 = ax0; by0 = ay0; bx1 = ax1; by1 = ay1; }
  }
  const fechado = bordaF === 0;
  // altura das letras originais (mediana dos pedaços de tinta): para conferir se a tradução não ficou bem menor
  let alturaLetra = 0;
  if (nb) {
    const visto = new Uint8Array(n), fila = new Int32Array(n), alturas = [];
    for (let s = 0; s < n && alturas.length < 400; s++) {
      if (!buracos[s] || pode[s] || visto[s]) continue;
      let ini = 0, fim = 0, y0 = h, y1 = -1;
      visto[s] = 1; fila[fim++] = s;
      while (ini < fim) {
        const p = fila[ini++], x = p % w, y = (p - x) / w;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && buracos[p - 1] && !pode[p - 1] && !visto[p - 1]) { visto[p - 1] = 1; fila[fim++] = p - 1; }
        if (x < w - 1 && buracos[p + 1] && !pode[p + 1] && !visto[p + 1]) { visto[p + 1] = 1; fila[fim++] = p + 1; }
        if (p >= w && buracos[p - w] && !pode[p - w] && !visto[p - w]) { visto[p - w] = 1; fila[fim++] = p - w; }
        if (p < n - w && buracos[p + w] && !pode[p + w] && !visto[p + w]) { visto[p + w] = 1; fila[fim++] = p + w; }
      }
      if (fim >= 6) alturas.push(y1 - y0 + 1);
    }
    if (alturas.length) { alturas.sort((a, b) => a - b); alturaLetra = alturas[alturas.length >> 1]; }
  }
  const res = {
    ...base, liso: true, fechado, R, interior, buracos, nBuracos: nb, alturaLetra,
    caixaInterior: { x: R.x + ix0, y: R.y + iy0, w: ix1 - ix0 + 1, h: iy1 - iy0 + 1 },
    caixaTexto: nb ? { x: R.x + bx0, y: R.y + by0, w: bx1 - bx0 + 1, h: by1 - by0 + 1 } : null,
  };
  if (fechado) res.forma = formaDoInterior(interior, w, h, R, res.caixaTexto, res.caixaInterior);
  return res;
}

// Para cada linha da imagem, o trecho do interior em volta do centro do texto.
function formaDoInterior(interior, w, h, R, caixaTexto, caixaInt) {
  const cxAbs = caixaTexto ? caixaTexto.x + caixaTexto.w / 2 : caixaInt.x + caixaInt.w / 2;
  const cx = Math.round(limitar(cxAbs - R.x, 0, w - 1));
  const esq = new Int32Array(h).fill(-1), dir = new Int32Array(h).fill(-1);
  let topo = -1, base = -1;
  for (let y = 0; y < h; y++) {
    let x0 = cx;
    if (!interior[y * w + x0]) {
      // centro fora (balão torto): pega o maior trecho da linha
      let melhor = 0, a = -1;
      for (let x = 0; x <= w; x++) {
        if (x < w && interior[y * w + x]) { if (a < 0) a = x; }
        else if (a >= 0) { if (x - a > melhor) { melhor = x - a; x0 = a; } a = -1; }
      }
      if (!melhor) continue;
    }
    let l = x0, r = x0;
    while (l > 0 && interior[y * w + l - 1]) l--;
    while (r < w - 1 && interior[y * w + r + 1]) r++;
    esq[y] = l; dir[y] = r;
    if (topo < 0) topo = y;
    base = y;
  }
  if (topo < 0) return null;
  const altura = base - topo + 1;
  const largura = caixaInt.w;
  const folga = Math.max(3, Math.min(altura, largura) * 0.08);
  return {
    topo: R.y + topo + folga, base: R.y + base - folga, folga,
    centroY: R.y + (topo + base) / 2,
    // menor trecho livre entre y0 e y1 (coordenadas da imagem)
    trecho(y0, y1) {
      let l = -Infinity, r = Infinity;
      for (let y = Math.floor(y0 - R.y); y <= Math.ceil(y1 - R.y); y++) {
        if (y < 0 || y >= h || esq[y] < 0) return null;
        l = Math.max(l, esq[y]); r = Math.min(dir[y], r);
      }
      const L = R.x + l + folga, Rr = R.x + r - folga;
      return Rr - L > 4 ? { l: L, r: Rr } : null;
    },
  };
}

// Apaga as letras do balão liso: preenche os buracos (e a borda serrilhada delas) com o fundo vizinho.
export function limparBalao(ctx, geo) {
  const { R, buracos, interior } = geo;
  const w = R.w, h = R.h, n = w * h;
  const img = ctx.getImageData(R.x, R.y, w, h);
  const d = img.data, cor = geo.cor;
  // letras + uma faixa de 5 px em volta: a compressão da imagem deixa um "fantasma" claro em volta das
  // letras que, se ficar, aparece como contorno das letras antigas atrás da tradução
  const naoBuraco = new Uint8Array(n);
  for (let i = 0; i < n; i++) naoBuraco[i] = buracos[i] ? 0 : 1;
  const dist = distancia(naoBuraco, w, h);
  const alvo = new Uint8Array(n);
  for (let i = 0; i < n; i++) alvo[i] = buracos[i] || (interior[i] && dist[i] <= 5) ? 1 : 0;
  // preenche de fora para dentro com a média dos vizinhos já conhecidos (segue degradês suaves)
  let pendentes = [];
  for (let i = 0; i < n; i++) if (alvo[i]) pendentes.push(i);
  const conhecido = new Uint8Array(n);
  for (let i = 0; i < n; i++) conhecido[i] = alvo[i] ? 0 : 1;
  for (let volta = 0; volta < 300 && pendentes.length; volta++) {
    const novos = [];
    const resto = [];
    for (const i of pendentes) {
      const x = i % w, y = (i - x) / w;
      let r = 0, g = 0, b = 0, q = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w || (!dx && !dy)) continue;
          const j = yy * w + xx;
          if (conhecido[j] && interior[j]) { r += d[j * 4]; g += d[j * 4 + 1]; b += d[j * 4 + 2]; q++; }
        }
      }
      if (q) novos.push(i, r / q, g / q, b / q); else resto.push(i);
    }
    if (!novos.length) break;
    for (let k = 0; k < novos.length; k += 4) {
      const i = novos[k];
      d[i * 4] = novos[k + 1]; d[i * 4 + 1] = novos[k + 2]; d[i * 4 + 2] = novos[k + 3]; d[i * 4 + 3] = 255;
      conhecido[i] = 1;
    }
    pendentes = resto;
  }
  for (const i of pendentes) { d[i * 4] = cor[0]; d[i * 4 + 1] = cor[1]; d[i * 4 + 2] = cor[2]; d[i * 4 + 3] = 255; }
  ctx.putImageData(img, R.x, R.y);
}

// Quebra o texto em linhas de larguras diferentes (sem cortar palavras). Devolve null se não couber.
function encherLinhas(ctx, palavras, larguras) {
  const linhas = [];
  let k = 0, atual = "";
  for (const p of palavras) {
    if (k >= larguras.length) return null;
    const teste = atual ? `${atual} ${p}` : p;
    if (ctx.measureText(teste).width <= larguras[k]) { atual = teste; continue; }
    if (!atual) return null; // palavra sozinha não cabe nesta linha
    linhas.push(atual); k++;
    if (k >= larguras.length || ctx.measureText(p).width > larguras[k]) return null;
    atual = p;
  }
  if (atual) linhas.push(atual);
  return linhas;
}

/**
 * Texto no formato do balão. `fonte(t)` devolve a string de fonte do canvas para o tamanho t.
 * Devolve { tam, linhas:[{texto, x, y}] } ou null.
 */
export function encaixarNaForma(ctx, texto, forma, fonte, escala = 1, minimo = 9, entrelinha = 1.12) {
  const paragrafos = String(texto).split(/\n/).map((p) => p.split(/\s+/).filter(Boolean));
  const palavras = paragrafos.flat();
  if (!palavras.length) return null;
  const alturaUtil = forma.base - forma.topo;
  if (alturaUtil < minimo) return null;
  const meio = forma.trecho(forma.centroY - 1, forma.centroY + 1);
  if (!meio) return null;
  const max = Math.max(minimo, Math.min(alturaUtil * 0.42, (meio.r - meio.l) * 0.3) * escala);
  for (let tam = max; tam >= minimo; tam -= Math.max(0.5, tam * 0.05)) {
    const f = fonte(tam);
    if (typeof f === "string") ctx.font = f;
    const al = tam * entrelinha;
    const maxLinhas = Math.floor(alturaUtil / al);
    for (let nl = 1; nl <= maxLinhas; nl++) {
      const topo = forma.centroY - (nl * al) / 2;
      if (topo < forma.topo - 0.5 || topo + nl * al > forma.base + 0.5) break;
      const faixas = [];
      let ok = true;
      for (let k = 0; k < nl; k++) {
        const t = forma.trecho(topo + k * al + al * 0.1, topo + (k + 1) * al - al * 0.1);
        if (!t) { ok = false; break; }
        faixas.push(t);
      }
      if (!ok) continue;
      // quebras de linha pedidas no texto (\n) viram linhas próprias
      let linhas;
      if (paragrafos.length > 1) {
        linhas = [];
        let k = 0;
        for (const par of paragrafos) {
          const sub = encherLinhas(ctx, par, faixas.slice(k).map((f) => f.r - f.l));
          if (!sub) { linhas = null; break; }
          linhas.push(...sub); k += sub.length;
        }
      } else linhas = encherLinhas(ctx, palavras, faixas.map((f) => f.r - f.l));
      if (!linhas || linhas.length > nl) continue;
      // centraliza o bloco de verdade (pode ter usado menos linhas)
      const usado = linhas.length;
      const topo2 = forma.centroY - (usado * al) / 2;
      const saida = [];
      for (let k = 0; k < usado; k++) {
        const t = forma.trecho(topo2 + k * al + al * 0.1, topo2 + (k + 1) * al - al * 0.1) || faixas[k];
        if (ctx.measureText(linhas[k]).width > t.r - t.l + 0.5) { saida.length = 0; break; }
        saida.push({ texto: linhas[k], x: (t.l + t.r) / 2, y: topo2 + k * al + al / 2, l: t.l, r: t.r });
      }
      if (saida.length === usado) return { tam, linhas: saida };
    }
  }
  return null;
}

// usados pelo detector (balão no toque, textos sem tradução)
export { fundoDoBalao, inundar, distancia, corDominante };
