// Monta a página final: apaga o texto original (limpeza), redesenha o fundo e escreve a tradução.
import { FONTES, familiaCss, fonteDoBalao, carregarFontesUsadas } from "./fontes.js";
import { limparTexto, analisarTexto } from "./limpeza.js";

export const TIPOS_BALAO = ["fala", "grito", "pensamento", "narracao", "placa", "sfx"];
export const MODOS_LIMPEZA = { auto: "Apagar e redesenhar o fundo", caixa: "Cobrir com caixa", nenhuma: "Não apagar" };

function quebrarLinhas(ctx, texto, larguraMax) {
  const linhas = [];
  for (const paragrafo of String(texto).split(/\n/)) {
    const palavras = paragrafo.split(/\s+/).filter(Boolean);
    let atual = "";
    for (let p of palavras) {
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

function fonteCanvas(nome, tam) {
  const f = FONTES[nome] || {};
  return `${f.estilo === "italic" ? "italic " : ""}${f.peso || "700"} ${tam}px ${familiaCss(nome)}`;
}

// Acha o maior tamanho de letra que cabe na caixa. minimo = menor tamanho aceitável.
export function ajustarTexto(ctx, texto, w, h, nomeFonte, escala = 1, minimo = 8) {
  const max = Math.max(minimo, Math.min(h * 0.6, w * 0.4) * escala);
  let tam = max, linhas = [], coube = false;
  for (; tam >= minimo; tam -= Math.max(0.5, tam * 0.05)) {
    ctx.font = fonteCanvas(nomeFonte, tam);
    linhas = quebrarLinhas(ctx, texto, w);
    const largura = Math.max(...linhas.map((l) => ctx.measureText(l).width));
    if (linhas.length * tam * 1.12 <= h && largura <= w + 0.5) { coube = true; break; }
  }
  if (!coube) {
    tam = minimo;
    ctx.font = fonteCanvas(nomeFonte, tam);
    linhas = quebrarLinhas(ctx, texto, w);
  }
  return { tam, linhas, coube };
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

// opcoes: { maiusculas, fontePadrao, semTexto }
export async function renderizar(img, baloes, opcoes = {}) {
  await carregarFontesUsadas(baloes, opcoes.fontePadrao);
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  const relatorio = [];

  // 1) apaga o texto original de todos os balões
  const infos = baloes.map((b) => {
    const modo = modoLimpeza(b);
    if (modo === "auto") return limparTexto(ctx, W, H, caixaTexto(b, W, H));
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

  // 2) escreve as traduções
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const minimo = Math.max(9, W * 0.0125);
  baloes.forEach((b, i) => {
    const texto = opcoes.maiusculas ? String(b.traducao || "").toUpperCase() : String(b.traducao || "");
    const info = infos[i];
    const item = { indice: i, restos: info?.restos || 0, coube: true, tamanho: 0, vazio: !texto.trim() };
    relatorio.push(item);
    if (!texto.trim() || opcoes.semTexto) return;
    const { x, y, w, h } = px(b, W, H);
    const nome = fonteDoBalao(b, opcoes.fontePadrao);
    const destaque = b.tipo === "sfx" || b.tipo === "grito";
    const margem = destaque ? 0.98 : 0.9;
    const { tam, linhas, coube } = ajustarTexto(ctx, texto, w * margem, h * margem, nome, b.escala || 1, minimo);
    item.coube = coube; item.tamanho = Math.round(tam);
    ctx.font = fonteCanvas(nome, tam);
    // cor automática: texto claro em fundo escuro
    const fundo = info?.fundo || [255, 255, 255];
    const lum = 0.299 * fundo[0] + 0.587 * fundo[1] + 0.114 * fundo[2];
    const corTexto = b.cor_texto || (lum < 110 ? "#ffffff" : "#111111");
    const corContorno = lum < 110 ? "#000000" : "#ffffff";
    const alturaLinha = tam * 1.12;
    const inicio = y + h / 2 - ((linhas.length - 1) * alturaLinha) / 2;
    const contorno = destaque || modoLimpeza(b) === "nenhuma" || (info && info.parcela < 0.5);
    linhas.forEach((linha, k) => {
      const ly = inicio + k * alturaLinha;
      if (contorno) {
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(2, tam * (destaque ? 0.22 : 0.16));
        ctx.strokeStyle = corContorno;
        ctx.strokeText(linha, x + w / 2, ly);
      }
      ctx.fillStyle = corTexto;
      ctx.fillText(linha, x + w / 2, ly);
    });
  });
  c.relatorio = relatorio;
  return c;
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
  return baloes.map((b0) => {
    const b = { ...b0 };
    if (modoLimpeza(b) === "nenhuma") return b;
    const a = analisarTexto(ctx, W, H, caixaTexto(b, W, H));
    if (!a?.uniao) return b;
    const u = a.uniao;
    const pct = (v, T) => Math.round((v / T) * 10000) / 100;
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
  });
}

export function canvasParaBlob(canvas, tipo = "image/jpeg", qualidade = 0.93) {
  return new Promise((ok, falha) => canvas.toBlob((b) => (b ? ok(b) : falha(new Error("Falha ao gerar imagem"))), tipo, qualidade));
}
