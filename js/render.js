// Monta a página final: apaga o texto original (limpeza), redesenha o fundo e escreve a tradução.
import { FONTES, familiaCss, fonteDoBalao, carregarFontesUsadas } from "./fontes.js";
import { limparTexto, analisarTexto, preencherMascara } from "./limpeza.js";
import { analisarBalao, limparBalao, encaixarNaForma } from "./balao.js";
import { balaoNoToque } from "./detector.js";
import { aplicarFonte, desenharLinhas, estilo, estimarRotacao, caixaEndireitada } from "./texto.js";

export const TIPOS_BALAO = ["fala", "grito", "pensamento", "narracao", "placa", "sfx"];
export const MODOS_LIMPEZA = { auto: "Apagar e redesenhar o fundo", ia: "Redesenhar com a IA de imagem", caixa: "Cobrir com caixa", nenhuma: "Não apagar" };

// quebrar=false: palavra maior que a linha = não cabe (devolve null) em vez de cortar a palavra.
function quebrarLinhas(ctx, texto, larguraMax, quebrar = true) {
  const linhas = [];
  for (const paragrafo of String(texto).split(/\n/)) {
    const palavras = paragrafo.split(/\s+/).filter(Boolean);
    let atual = "";
    for (let p of palavras) {
      if (!quebrar && ctx.measureText(p).width > larguraMax) return null;
      while (ctx.measureText(p).width > larguraMax && p.length > 1) {
        let i = p.length - 1;
        while (i > 1 && ctx.measureText(p.slice(0, i) + "-").width > larguraMax) i--;
        if (atual) { linhas.push(atual); atual = ""; }
        linhas.push(p.slice(0, i) + "-");
        p = p.slice(i);
      }
      const teste = atual ? atual + " " + p : p;
      if (ctx.measureText(teste).width <= larguraMax || !atual) atual = teste;
      else { linhas.push(atual); atual = p; }
    }
    if (atual) linhas.push(atual);
  }
  return linhas.length ? linhas : [""];
}


// Acha o maior tamanho de letra que cabe na caixa. minimo = menor tamanho aceitável.
// Primeiro tenta sem cortar palavras; só corta palavra se não houver outro jeito.
// b (opcional) = balão, para negrito/itálico/espaçamento/entrelinha escolhidos.
export function ajustarTexto(ctx, texto, w, h, nomeFonte, escala = 1, minimo = 8, b = {}) {
  const ent = Number(b.entrelinha) || 1.12;
  // efeito sonoro pode ocupar quase toda a altura (letras grandes); fala fica mais contida
  const fh = b.tipo === "sfx" ? 0.88 : 0.6, fw = b.tipo === "sfx" ? 0.6 : 0.4;
  const max = Math.max(minimo, Math.min(h * fh, w * fw) * escala);
  let tam = max, linhas = [], coube = false;
  for (const quebrar of [false, true]) {
    for (tam = max; tam >= minimo; tam -= Math.max(0.5, tam * 0.05)) {
      aplicarFonte(ctx, nomeFonte, tam, b);
      linhas = quebrarLinhas(ctx, texto, w, quebrar);
      if (!linhas) continue;
      const largura = Math.max(...linhas.map((l) => ctx.measureText(l).width));
      if (((linhas.length - 1) * ent + 1.12) * tam <= h && largura <= w + 0.5) { coube = true; break; }
    }
    if (coube) break;
  }
  let excesso = 1;
  if (!coube) {
    tam = minimo;
    aplicarFonte(ctx, nomeFonte, tam, b);
    linhas = quebrarLinhas(ctx, texto, w);
    // quanto o texto passou do espaço no menor tamanho (1.4 = precisa de 40% a mais)
    const alto = ((linhas.length - 1) * ent + 1.12) * tam, largo = Math.max(...linhas.map((l) => ctx.measureText(l).width));
    excesso = Math.max(alto / Math.max(1, h), largo / Math.max(1, w), 1.05);
  }
  return { tam, linhas, coube, excesso };
}

function retanguloArredondado(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Modo de limpeza do balão (compatível com o campo antigo "fundo").
export function modoLimpeza(b) {
  if (b.limpeza) return b.limpeza;
  if (b.fundo === false) return "nenhuma";
  return "auto";
}

const px = (b, W, H, pref = "") => ({
  x: (b[pref ? pref + "x" : "x"] / 100) * W, y: (b[pref ? pref + "y" : "y"] / 100) * H,
  w: (b[pref ? pref + "w" : "w"] / 100) * W, h: (b[pref ? pref + "h" : "h"] / 100) * H,
});
export const caixaTexto = (b, W, H) => (b.tw ? px(b, W, H, "t") : px(b, W, H));

export async function carregarFontes(baloes = [], fontePadrao) {
  await carregarFontesUsadas(baloes, fontePadrao);
}

// Retoques feitos à mão no editor (pinceladas em pixels): "apagar" (preenche com o que está em volta),
// "pintar" (cor escolhida) e "original" (traz de volta a imagem original). img = imagem original.
export function aplicarRetoques(ctx, img, W, H, lista = []) {
  for (const t of lista) {
    const pts = (t?.pts || []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!pts.length) continue;
    const r = Math.max(1, Number(t.r) || 8);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const R = { x: Math.max(0, Math.floor(Math.min(...xs) - r - 3)), y: Math.max(0, Math.floor(Math.min(...ys) - r - 3)) };
    R.w = Math.min(W, Math.ceil(Math.max(...xs) + r + 3)) - R.x;
    R.h = Math.min(H, Math.ceil(Math.max(...ys) + r + 3)) - R.y;
    if (R.w < 1 || R.h < 1) continue;
    const mc = document.createElement("canvas");
    mc.width = R.w; mc.height = R.h;
    const m = mc.getContext("2d", { willReadFrequently: true });
    m.lineCap = "round"; m.lineJoin = "round"; m.lineWidth = r * 2; m.strokeStyle = "#fff"; m.fillStyle = "#fff";
    if (pts.length === 1) { m.beginPath(); m.arc(pts[0][0] - R.x, pts[0][1] - R.y, r, 0, Math.PI * 2); m.fill(); }
    else { m.beginPath(); pts.forEach(([x, y], k) => (k ? m.lineTo(x - R.x, y - R.y) : m.moveTo(x - R.x, y - R.y))); m.stroke(); }
    if (t.tipo === "pintar" || t.tipo === "original") {
      m.globalCompositeOperation = "source-in";
      if (t.tipo === "pintar") { m.fillStyle = /^#[0-9a-f]{6}$/i.test(t.cor || "") ? t.cor : "#ffffff"; m.fillRect(0, 0, R.w, R.h); }
      else m.drawImage(img, R.x, R.y, R.w, R.h, 0, 0, R.w, R.h);
      ctx.drawImage(mc, R.x, R.y);
    } else {
      const md = m.getImageData(0, 0, R.w, R.h).data;
      const mask = new Uint8Array(R.w * R.h);
      for (let i = 0; i < mask.length; i++) mask[i] = md[i * 4 + 3] > 40 ? 1 : 0;
      const dados = ctx.getImageData(R.x, R.y, R.w, R.h);
      preencherMascara(dados.data, R.w, R.h, mask);
      ctx.putImageData(dados, R.x, R.y);
    }
  }
}

// opcoes: { maiusculas, fontePadrao, semTexto, retoques (em pixels desta imagem) }
export async function renderizar(img, baloes, opcoes = {}) {
  await carregarFontesUsadas(baloes, opcoes.fontePadrao);
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  const relatorio = [];

  // 0) analisa cada balão na imagem original (formato, cor do fundo, letras) antes de apagar qualquer coisa
  const geos = baloes.map((b) => {
    const modo = modoLimpeza(b);
    if (modo === "nenhuma" || modo === "caixa") return null;
    return geoDoBalao(img, ctx, W, H, b, baloes);
  });

  // remendos redesenhados pela IA de imagem (guardados no armazenamento)
  const remendos = await Promise.all(baloes.map(async (b) => {
    if (!b.repintura?.path || !opcoes.carregarRemendo || modoLimpeza(b) === "nenhuma" || modoLimpeza(b) === "caixa") return null;
    try { return await opcoes.carregarRemendo(b.repintura.path); } catch { return null; }
  }));

  // 1) apaga o texto original de todos os balões
  const infos = baloes.map((b, i) => {
    const modo = modoLimpeza(b);
    const geo = geos[i];
    if (remendos[i]) {
      const r = b.repintura;
      ctx.drawImage(remendos[i], r.x, r.y, r.w, r.h);
      return { fundo: geo?.cor || [255, 255, 255], parcela: 0.3, repintado: true, restos: 0 };
    }
    if ((modo === "auto" || modo === "ia") && geo?.liso && geo.nBuracos) {
      limparBalao(ctx, geo);
      return { fundo: geo.cor, parcela: 1, liso: true, restos: 0 };
    }
    if (modo === "auto" || modo === "ia") {
      const r = limparTexto(ctx, W, H, caixaTexto(b, W, H));
      return r ? { ...r, arte: !geo?.liso } : r;
    }
    if (modo === "caixa") {
      const { x, y, w, h } = px(b, W, H);
      const t = caixaTexto(b, W, H);
      const ux = Math.min(x, t.x), uy = Math.min(y, t.y);
      const uw = Math.max(x + w, t.x + t.w) - ux, uh = Math.max(y + h, t.y + t.h) - uy;
      const pad = Math.min(uw, uh) * 0.08;
      ctx.fillStyle = b.cor_fundo || "#ffffff";
      retanguloArredondado(ctx, ux - pad, uy - pad, uw + pad * 2, uh + pad * 2, Math.min(uw, uh) * 0.25);
      ctx.fill();
      return { fundo: [255, 255, 255], parcela: 1, caixa: true };
    }
    return null;
  });

  // 1b) retoques feitos à mão (depois da limpeza, antes do texto: o texto novo fica sempre por cima)
  if (opcoes.retoques?.length) aplicarRetoques(ctx, img, W, H, opcoes.retoques);

  // 2) escreve as traduções
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const minimo = Math.max(9, W * 0.0125);
  baloes.forEach((b, i) => {
    const texto = opcoes.maiusculas ? String(b.traducao || "").toUpperCase() : String(b.traducao || "");
    const info = infos[i];
    const item = { indice: i, restos: info?.restos || 0, coube: true, tamanho: 0, vazio: !texto.trim(), arte: !!info?.arte, repintado: !!info?.repintado };
    relatorio.push(item);
    if (!texto.trim() || opcoes.semTexto) return;
    let { x, y, w, h } = px(b, W, H);
    const nome = fonteDoBalao(b, opcoes.fontePadrao);
    const destaque = b.tipo === "sfx" || b.tipo === "grito";
    const margem = destaque ? 0.98 : 0.9;
    const geo = geos[i];
    const est = estilo(b);
    // texto girado, inclinado ou em curva: usa a caixa do balão como está (o bloco gira em volta do centro dela)
    const transformado = !!(est.rotacao || est.inclinacao || est.curva);
    // balão fechado: o texto segue o formato do balão (não passa da borda nem dos espinhos)
    let forma = null;
    if (geo?.liso && geo.fechado && geo.forma && !b.livre && !transformado) {
      forma = encaixarNaForma(ctx, texto, geo.forma, (t) => aplicarFonte(ctx, nome, t, b), b.escala || 1, minimo, est.entrelinha);
    }
    let tam, linhas, coube;
    if (forma) {
      ({ tam } = forma); coube = true;
      linhas = forma.linhas;
    } else {
      if (transformado) {
        // caixa do balão, mas nunca menor que o texto original endireitado (a IA às vezes manda uma área fininha)
        if (!b.livre && est.rotacao && !est.curva) {
          // (a letra ocupa ~60% da altura da caixa no ajuste: folga para a tradução sair do tamanho do original)
          const t = caixaEndireitada(caixaTexto(b, W, H), est.rotacao);
          const tw = t.w * 1.15, th = t.h * 1.4;
          if (w < tw || h < th) {
            // área estreita demais: centra no texto original
            w = Math.max(w, tw); h = Math.max(h, th);
            x = t.x + t.w / 2 - w / 2; y = t.y + t.h / 2 - h / 2;
          }
        }
      } else if (geo?.liso && geo.fechado && !b.livre) {
        // não coube no formato: usa o retângulo de dentro do balão, nunca fora dele
        const ci = geo.caixaInterior, f = geo.forma?.folga || 4;
        x = ci.x + f; y = ci.y + f; w = Math.max(8, ci.w - 2 * f); h = Math.max(8, ci.h - 2 * f);
      } else {
        // a tradução pode usar pelo menos o espaço que o texto original ocupava (a área da IA às vezes vem estreita)
        if (!b.livre) {
          const t = caixaTexto(b, W, H);
          const x0 = Math.min(x, t.x), y0 = Math.min(y, t.y), x1 = Math.max(x + w, t.x + t.w), y1 = Math.max(y + h, t.y + t.h);
          x = x0; y = y0; w = x1 - x0; h = y1 - y0;
        }
        // caixa estreita demais (IA errou): alarga até caber a palavra mais longa num tamanho legível
        aplicarFonte(ctx, nome, minimo * 1.5, b);
        const maior = Math.max(...texto.split(/\s+/).map((p) => ctx.measureText(p).width));
        if (w * margem < maior) { const nw = Math.min(W, maior / margem + 4); x = Math.max(0, Math.min(W - nw, x + w / 2 - nw / 2)); w = nw; }
        if (h * margem < minimo * 1.5 * 1.2) { const nh = Math.min(H, (minimo * 1.5 * 1.2) / margem + 2); y = Math.max(0, Math.min(H - nh, y + h / 2 - nh / 2)); h = nh; }
      }
      const aj = ajustarTexto(ctx, texto, w * margem, h * margem, nome, b.escala || 1, minimo, b);
      tam = aj.tam; coube = aj.coube;
      if (!coube) item.excesso = Math.round(aj.excesso * 100) / 100;
      const al = aj.tam * est.entrelinha;
      const inicio = y + h / 2 - ((aj.linhas.length - 1) * al) / 2;
      const l0 = x + (w * (1 - margem)) / 2, r0 = l0 + w * margem;
      linhas = aj.linhas.map((t, k) => ({ texto: t, x: x + w / 2, y: inicio + k * al, l: l0, r: r0 }));
    }
    item.coube = coube; item.tamanho = Math.round(tam);
    // bem menor que o texto original (a tradução saiu longa demais para o balão): vale conferir/encurtar
    if (b.al && !b.livre && texto.trim().length > 6) {
      const original = ((b.al / 100) * W) / 0.72; // tamanho de fonte aproximado das letras originais
      item.proporcao = Math.round((tam / original) * 100) / 100;
      if (tam < original * 0.55) item.pequeno = true;
    }
    aplicarFonte(ctx, nome, tam, b);
    // cor automática: texto claro em fundo escuro
    const fundo = info?.fundo || [255, 255, 255];
    const lum = 0.299 * fundo[0] + 0.587 * fundo[1] + 0.114 * fundo[2];
    const corTexto = b.cor_texto || (lum < 110 ? "#ffffff" : "#111111");
    const corContorno = lum < 110 ? "#000000" : "#ffffff";
    const contorno = destaque || modoLimpeza(b) === "nenhuma" || (info && (info.parcela < 0.5 || info.repintado));
    // centro do giro: meio do bloco de texto
    const ys = linhas.map((l) => l.y);
    const centro = transformado ? { x: x + w / 2, y: y + h / 2 } : { x: x + w / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    desenharLinhas(ctx, linhas, b, { tam, centro, corTexto, corContorno, contornoAuto: contorno, destaque });
    ctx.letterSpacing = "0px";
  });
  c.relatorio = relatorio;
  return c;
}

// A análise do balão só depende da imagem original e das caixas: guarda para não refazer a cada redesenho.
const cacheGeo = new WeakMap();
function geoDoBalao(img, ctx, W, H, b, todos = []) {
  const t = caixaTexto(b, W, H), a = px(b, W, H);
  // textos dos outros balões (para dividir balões grudados)
  const outros = todos.filter((o) => o !== b && modoLimpeza(o) !== "nenhuma").map((o) => caixaTexto(o, W, H));
  const chave = [t.x, t.y, t.w, t.h, a.x, a.y, a.w, a.h, ...outros.flatMap((o) => [o.x, o.y, o.w, o.h])].map(Math.round).join(",");
  let m = cacheGeo.get(img);
  if (!m) { m = new Map(); cacheGeo.set(img, m); }
  if (!m.has(chave)) {
    let g = null;
    try { g = analisarBalao(ctx, W, H, t, a, outros); } catch { g = null; }
    if (m.size > 300) m.clear();
    m.set(chave, g);
  }
  return m.get(chave);
}

// Para cada balão: "liso" (fundo de cor única: o site apaga bem sozinho) ou "arte" (texto sobre o desenho).
export function fundosDosBaloes(img, baloes) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  return baloes.map((b) => (geoDoBalao(img, ctx, W, H, b, baloes)?.liso ? "liso" : "arte"));
}

// Depois da IA: ajusta cada balão às letras de verdade da imagem.
// - caixa do texto original (tx..) = onde as letras realmente estão
// - caixa da tradução (x..) = área do balão indicada pela IA, garantindo que cubra o texto original
export function refinarBaloes(img, baloes) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  const outrosDe = (b0) => baloes.filter((o) => o !== b0 && modoLimpeza(o) !== "nenhuma").map((o) => caixaTexto(o, W, H));
  return baloes.map((b0) => ajustarGiro(ctx, W, H, refinarUm(ctx, W, H, b0, outrosDe(b0))));
}

// Texto inclinado: usa o ângulo da IA ou mede nas letras (efeitos sonoros, placas e texto sobre o desenho)
// e troca a caixa reta pela caixa do texto "endireitado", que depois é girada.
function ajustarGiro(ctx, W, H, b) {
  if (b.giro_ajustado || modoLimpeza(b) === "nenhuma" || b.livre) return b;
  let ang = Number(b.rotacao) || 0;
  if (!ang && (b.tipo === "sfx" || b.tipo === "placa" || b.fundo_detectado === "arte")) {
    const r = estimarRotacao(ctx, W, H, caixaTexto(b, W, H));
    if (r && Math.abs(r.angulo) >= 6 && r.confianca >= 1.35) ang = r.angulo;
  }
  if (Math.abs(ang) < 3) { if (b.rotacao) b.rotacao = 0; return b; }
  const pct = (v, T) => Math.round((v / T) * 10000) / 100;
  const nova = caixaEndireitada(px(b, W, H), ang);
  b.x = pct(nova.x, W); b.y = pct(nova.y, H); b.w = pct(nova.w, W); b.h = pct(nova.h, H);
  b.rotacao = ang;
  b.giro_ajustado = true;
  return b;
}

function refinarUm(ctx, W, H, b0, outros = []) {
  {
    const b = { ...b0 };
    delete b.sem_letras;
    if (modoLimpeza(b) === "nenhuma") return b;
    const pct = (v, T) => Math.round((v / T) * 10000) / 100;
    // balão liso detectado: caixa do texto = letras de verdade; área = interior do balão
    let geo = null;
    try { geo = analisarBalao(ctx, W, H, caixaTexto(b, W, H), px(b, W, H), outros); } catch { geo = null; }
    if (geo?.liso && geo.caixaTexto) {
      const t = geo.caixaTexto;
      b.tx = pct(t.x, W); b.ty = pct(t.y, H); b.tw = pct(t.w, W); b.th = pct(t.h, H);
      // altura das letras originais (em % da LARGURA: vale igual na página montada com a vizinha)
      if (geo.alturaLetra) b.al = pct(geo.alturaLetra, W);
      if (geo.fechado) {
        const ci = geo.caixaInterior;
        b.x = pct(ci.x, W); b.y = pct(ci.y, H); b.w = pct(ci.w, W); b.h = pct(ci.h, H);
      } else {
        // texto pequeno num balão grande (a janela da análise não pegou o balão todo): procura o balão
        // inteiro a partir do meio das letras; a tradução usa o espaço todo de dentro dele
        let r = null;
        try { r = balaoNoToque(ctx, W, H, t.x + t.w / 2, t.y + t.h / 2); } catch { r = null; }
        const a = r?.area;
        if (r?.fechado && a.x <= t.x + 1 && a.y <= t.y + 1 && a.x + a.w >= t.x + t.w - 1 && a.y + a.h >= t.y + t.h - 1 && a.w * a.h < W * H * 0.45) {
          b.x = pct(a.x, W); b.y = pct(a.y, H); b.w = pct(a.w, W); b.h = pct(a.h, H);
        }
      }
      b.fundo_detectado = "liso";
      return b;
    }
    b.fundo_detectado = "arte";
    const a = analisarTexto(ctx, W, H, caixaTexto(b, W, H));
    // nenhuma letra embaixo da caixa: a IA pode ter posto a tradução no lugar errado (o detector procura o texto)
    if (!a?.uniao) { b.sem_letras = true; return b; }
    if (a.alturaLetra) b.al = pct(a.alturaLetra, W);
    const u = a.uniao;
    b.tx = pct(u.x, W); b.ty = pct(u.y, H); b.tw = pct(u.w, W); b.th = pct(u.h, H);
    // área da tradução: no mínimo o texto original com uma folga
    const L = px(b, W, H);
    const fx = u.w * 0.08, fy = u.h * 0.12;
    const nx = Math.min(L.x, u.x - fx), ny = Math.min(L.y, u.y - fy);
    const nw = Math.max(L.x + L.w, u.x + u.w + fx) - nx, nh = Math.max(L.y + L.h, u.y + u.h + fy) - ny;
    // não deixa a área explodir se a IA errou feio
    if (nw < u.w * 2.6 && nh < u.h * 3) {
      b.x = pct(Math.max(0, nx), W); b.y = pct(Math.max(0, ny), H);
      b.w = pct(Math.min(W - Math.max(0, nx), nw), W); b.h = pct(Math.min(H - Math.max(0, ny), nh), H);
    } else {
      b.x = pct(Math.max(0, u.x - fx), W); b.y = pct(Math.max(0, u.y - fy), H);
      b.w = pct(u.w + fx * 2, W); b.h = pct(u.h + fy * 2, H);
    }
    return b;
  }
}

export function canvasParaBlob(canvas, tipo = "image/jpeg", qualidade = 0.93) {
  return new Promise((ok, falha) => canvas.toBlob((b) => (b ? ok(b) : falha(new Error("Falha ao gerar imagem"))), tipo, qualidade));
}
