// Limpeza do texto original: encontra as letras de verdade em volta da caixa que a IA indicou
// (mesmo que a caixa esteja errada/pequena), apaga e redesenha o fundo.
// Fundo liso (balão branco/escuro) -> pinta com a cor do fundo.
// Fundo com desenho -> "inpainting": preenche de fora para dentro com as cores vizinhas.

const limitar = (v, a, b) => Math.max(a, Math.min(b, v));

function corDominante(d, n) {
  const contagem = new Map();
  for (let i = 0; i < n; i++) {
    const k = ((d[i * 4] >> 4) << 8) | ((d[i * 4 + 1] >> 4) << 4) | (d[i * 4 + 2] >> 4);
    contagem.set(k, (contagem.get(k) || 0) + 1);
  }
  let melhor = 0, chave = 0;
  for (const [k, c] of contagem) if (c > melhor) { melhor = c; chave = k; }
  let r = 0, g = 0, b = 0, q = 0;
  for (let i = 0; i < n; i++) {
    const k = ((d[i * 4] >> 4) << 8) | ((d[i * 4 + 1] >> 4) << 4) | (d[i * 4 + 2] >> 4);
    if (k === chave) { r += d[i * 4]; g += d[i * 4 + 1]; b += d[i * 4 + 2]; q++; }
  }
  return { cor: [Math.round(r / q), Math.round(g / q), Math.round(b / q)], parcela: melhor / n };
}

// Componentes conectados (8 vizinhos) da máscara de "tinta".
function componentes(tinta, w, h) {
  const rot = new Int32Array(w * h).fill(-1);
  const lista = [];
  const pilha = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!tinta[i] || rot[i] !== -1) continue;
    const id = lista.length;
    const c = { id, minx: w, miny: h, maxx: 0, maxy: 0, n: 0, toca: false };
    let topo = 0;
    pilha[topo++] = i; rot[i] = id;
    while (topo) {
      const p = pilha[--topo];
      const x = p % w, y = (p - x) / w;
      c.n++;
      if (x < c.minx) c.minx = x; if (x > c.maxx) c.maxx = x;
      if (y < c.miny) c.miny = y; if (y > c.maxy) c.maxy = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) c.toca = true;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (tinta[q] && rot[q] === -1) { rot[q] = id; pilha[topo++] = q; }
        }
      }
    }
    lista.push(c);
  }
  return { rot, lista };
}

const cruza = (c, r) => !(c.maxx < r.x || c.minx > r.x + r.w || c.maxy < r.y || c.miny > r.y + r.h);
const dentro = (c, r) => c.minx >= r.x && c.maxx <= r.x + r.w && c.miny >= r.y && c.maxy <= r.y + r.h;

// Analisa (sem alterar) a região em volta de `caixa` (em pixels). Cresce a região se as letras passarem da borda.
export function analisarTexto(ctx, W, H, caixa) {
  let fatorX = 0.25, fatorY = 0.45;
  let res = null;
  for (let tentativa = 0; tentativa < 4; tentativa++) {
    const mx = Math.max(10, caixa.w * fatorX), my = Math.max(10, caixa.h * fatorY);
    const R = {
      x: Math.floor(limitar(caixa.x - mx, 0, W - 1)),
      y: Math.floor(limitar(caixa.y - my, 0, H - 1)),
    };
    R.w = Math.ceil(limitar(caixa.x + caixa.w + mx, 1, W)) - R.x;
    R.h = Math.ceil(limitar(caixa.y + caixa.h + my, 1, H)) - R.y;
    if (R.w < 3 || R.h < 3) return null;
    const dados = ctx.getImageData(R.x, R.y, R.w, R.h);
    const d = dados.data, n = R.w * R.h;
    const { cor, parcela } = corDominante(d, n);
    const limiar = parcela > 0.45 ? 70 : 55;
    const dist = new Uint8Array(n);
    const tinta = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const v = Math.max(Math.abs(d[i * 4] - cor[0]), Math.abs(d[i * 4 + 1] - cor[1]), Math.abs(d[i * 4 + 2] - cor[2]));
      dist[i] = v;
      tinta[i] = v > limiar ? 1 : 0;
    }
    const { rot, lista } = componentes(tinta, R.w, R.h);
    // núcleo = caixa da IA, em coordenadas da região, com folga pequena
    const nucleo = {
      x: caixa.x - R.x - caixa.w * 0.06, y: caixa.y - R.y - caixa.h * 0.1,
      w: caixa.w * 1.12, h: caixa.h * 1.2,
    };
    const grande = (c) => (c.maxy - c.miny) > R.h * 0.85 || (c.maxx - c.minx) > R.w * 0.95 || c.n > n * 0.35;
    let escolhidos = lista.filter((c) => c.n >= 2 && cruza(c, nucleo) && !grande(c));
    const tocamBorda = escolhidos.filter((c) => c.toca);
    if (!escolhidos.length) { res = { R, cor, parcela, dist, rot, escolhidos: [], uniao: null, restos: 0 }; break; }
    // letras cortadas pela borda da região: aumenta e tenta de novo
    if (tocamBorda.length && tentativa < 3) {
      const u = tocamBorda.reduce((a, c) => ({
        minx: Math.min(a.minx, c.minx), maxx: Math.max(a.maxx, c.maxx), miny: Math.min(a.miny, c.miny), maxy: Math.max(a.maxy, c.maxy),
      }), { minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity });
      // se o que toca a borda é enorme (contorno do balão/quadro), não adianta crescer
      const altura = escolhidos.reduce((m, c) => Math.max(m, c.maxy - c.miny), 0);
      if ((u.maxy - u.miny) <= Math.max(altura, 4) * 1.5) {
        fatorX *= 1.8; fatorY *= 1.8;
        continue;
      }
    }
    escolhidos = escolhidos.filter((c) => !c.toca);
    if (!escolhidos.length) { res = { R, cor, parcela, dist, rot, escolhidos: [], uniao: null, restos: tocamBorda.length }; break; }
    // pega pontinhos, acentos e pontuação perto das letras escolhidas
    let u = escolhidos.reduce((a, c) => ({
      minx: Math.min(a.minx, c.minx), maxx: Math.max(a.maxx, c.maxx), miny: Math.min(a.miny, c.miny), maxy: Math.max(a.maxy, c.maxy),
    }), { minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity });
    const alturaLetra = escolhidos.map((c) => c.maxy - c.miny + 1).sort((a, b) => a - b)[Math.floor(escolhidos.length / 2)] || 10;
    const folga = alturaLetra * 0.9;
    const zona = { x: u.minx - folga, y: u.miny - folga, w: u.maxx - u.minx + folga * 2, h: u.maxy - u.miny + folga * 2 };
    // a zona das letras encostou na borda da região: pode ter pontuação/letras fora -> cresce e refaz
    if (tentativa < 3 && (zona.x < 1 || zona.y < 1 || zona.x + zona.w > R.w - 1 || zona.y + zona.h > R.h - 1)) {
      const podeX = R.x > 0 || R.x + R.w < W, podeY = R.y > 0 || R.y + R.h < H;
      if (podeX || podeY) { fatorX *= 1.6; fatorY *= 1.6; continue; }
    }
    const ids = new Set(escolhidos.map((c) => c.id));
    // vai juntando o que está perto (letra a letra), até não achar mais nada
    for (let rodada = 0; rodada < 8; rodada++) {
      const z = { x: u.minx - folga, y: u.miny - folga, w: u.maxx - u.minx + folga * 2, h: u.maxy - u.miny + folga * 2 };
      let achou = false;
      for (const c of lista) {
        if (ids.has(c.id) || c.toca || grande(c)) continue;
        if (dentro(c, z) && (c.maxy - c.miny) < alturaLetra * 2.5) {
          escolhidos.push(c); ids.add(c.id); achou = true;
          u = { minx: Math.min(u.minx, c.minx), maxx: Math.max(u.maxx, c.maxx), miny: Math.min(u.miny, c.miny), maxy: Math.max(u.maxy, c.maxy) };
        }
      }
      if (!achou) break;
    }
    u = escolhidos.reduce((a, c) => ({
      minx: Math.min(a.minx, c.minx), maxx: Math.max(a.maxx, c.maxx), miny: Math.min(a.miny, c.miny), maxy: Math.max(a.maxy, c.maxy),
    }), { minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity });
    res = {
      R, cor, parcela, dist, rot, escolhidos, ids,
      uniao: { x: R.x + u.minx, y: R.y + u.miny, w: u.maxx - u.minx + 1, h: u.maxy - u.miny + 1 },
      restos: tocamBorda.length, alturaLetra,
    };
    break;
  }
  return res;
}

// Apaga o texto original e redesenha o fundo. Devolve informações para a revisão.
export function limparTexto(ctx, W, H, caixa) {
  const a = analisarTexto(ctx, W, H, caixa);
  if (!a) return null;
  const { R, cor, parcela, dist, rot, escolhidos } = a;
  if (!escolhidos.length) return { fundo: cor, parcela, uniao: null, restos: a.restos, limpou: 0 };
  const w = R.w, h = R.h, n = w * h;
  const ids = new Set(escolhidos.map((c) => c.id));
  // máscara = letras + contorno suave (anti-aliasing) com 2px de folga
  let mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (rot[i] !== -1 && ids.has(rot[i])) mask[i] = 1;
  for (let passo = 0; passo < 2; passo++) {
    const nova = mask.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i]) continue;
      if ((x > 0 && mask[i - 1]) || (x < w - 1 && mask[i + 1]) || (y > 0 && mask[i - w]) || (y < h - 1 && mask[i + w])) {
        if (dist[i] > 18 || passo === 0) nova[i] = 1;
      }
    }
    mask = nova;
  }
  const dados = ctx.getImageData(R.x, R.y, w, h);
  const d = dados.data;
  if (parcela > 0.5) {
    for (let i = 0; i < n; i++) if (mask[i]) { d[i * 4] = cor[0]; d[i * 4 + 1] = cor[1]; d[i * 4 + 2] = cor[2]; d[i * 4 + 3] = 255; }
  } else {
    preencherMascara(d, w, h, mask);
  }
  ctx.putImageData(dados, R.x, R.y);
  return { fundo: cor, parcela, uniao: a.uniao, restos: a.restos, limpou: escolhidos.length, alturaLetra: a.alturaLetra };
}

/**
 * "Inpainting" por difusão: preenche os pixels da máscara de fora para dentro, cada um com a média dos
 * vizinhos já conhecidos (camada por camada). Usado na limpeza do texto sobre o desenho e no pincel "apagar".
 * d = dados RGBA (alterados no lugar), mask[i] = 1 onde preencher.
 */
export function preencherMascara(d, w, h, mask) {
  const n = w * h;
  const conhecido = new Uint8Array(n), naFila = new Uint8Array(n);
  for (let i = 0; i < n; i++) conhecido[i] = mask[i] ? 0 : 1;
  const vizinhoConhecido = (i) => {
    const x = i % w, y = (i - x) / w;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx; if (xx < 0 || xx >= w || (!dx && !dy)) continue;
        if (conhecido[yy * w + xx]) return true;
      }
    }
    return false;
  };
  let frente = [];
  for (let i = 0; i < n; i++) if (!conhecido[i] && vizinhoConhecido(i)) { frente.push(i); naFila[i] = 1; }
  while (frente.length) {
    const cores = new Float32Array(frente.length * 3);
    frente.forEach((i, k) => {
      const x = i % w, y = (i - x) / w;
      let r = 0, g = 0, b = 0, q = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w || (!dx && !dy)) continue;
          const j = yy * w + xx;
          if (conhecido[j]) { r += d[j * 4]; g += d[j * 4 + 1]; b += d[j * 4 + 2]; q++; }
        }
      }
      cores[k * 3] = r / q; cores[k * 3 + 1] = g / q; cores[k * 3 + 2] = b / q;
    });
    const proxima = [];
    frente.forEach((i, k) => {
      d[i * 4] = cores[k * 3]; d[i * 4 + 1] = cores[k * 3 + 1]; d[i * 4 + 2] = cores[k * 3 + 2]; d[i * 4 + 3] = 255;
      conhecido[i] = 1;
    });
    for (const i of frente) {
      const x = i % w, y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (!conhecido[j] && !naFila[j]) { naFila[j] = 1; proxima.push(j); }
        }
      }
    }
    frente = proxima;
  }
}
