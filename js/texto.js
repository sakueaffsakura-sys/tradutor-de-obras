// Estilo do texto traduzido: giro, inclinação, curva, alinhamento, negrito/itálico, entrelinha,
// espaçamento entre letras, contorno, sombra. E a detecção da inclinação do texto original.
import { FONTES, familiaCss } from "./fontes.js";
import { analisarTexto } from "./limpeza.js";

export const ALINHAMENTOS = { centro: "Centro", esquerda: "Esquerda", direita: "Direita" };
export const CONTORNOS = { auto: "Contorno automático", sim: "Sempre contorno", nao: "Sem contorno" };
const rad = (g) => ((Number(g) || 0) * Math.PI) / 180;

// Valores padrão do estilo (o que não está no balão usa estes).
export const ESTILO_PADRAO = { rotacao: 0, inclinacao: 0, curva: 0, alinhamento: "centro", entrelinha: 1.12, espacamento: 0, contorno: "auto", espessura: 1, sombra: false };
export const CAMPOS_ESTILO = ["rotacao", "inclinacao", "curva", "alinhamento", "entrelinha", "espacamento", "contorno", "espessura", "sombra", "negrito", "italico", "cor_texto", "cor_contorno", "fonte", "escala"];
export const estilo = (b) => ({ ...ESTILO_PADRAO, ...Object.fromEntries(Object.entries(b || {}).filter(([k, v]) => k in ESTILO_PADRAO && v != null)) });

// String de fonte do canvas com as escolhas do balão (negrito/itálico por cima da fonte).
export function fonteCss(nome, tam, b = {}) {
  const f = FONTES[nome] || {};
  const italico = b.italico != null ? b.italico : f.estilo === "italic";
  const peso = b.negrito === true ? "900" : b.negrito === false ? "400" : (f.peso || "700");
  return `${italico ? "italic " : ""}${peso} ${tam}px ${familiaCss(nome)}`;
}
// Aplica fonte + espaçamento entre letras (em fração do tamanho da letra).
export function aplicarFonte(ctx, nome, tam, b = {}) {
  ctx.font = fonteCss(nome, tam, b);
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${(Number(b.espacamento) || 0) * tam}px`;
}

/**
 * A IA (e a detecção) dão a caixa reta em volta do texto inclinado. Para escrever girado, a caixa
 * certa é a do texto "endireitado" com o mesmo centro. Entrada/saída em pixels.
 */
export function caixaEndireitada(caixa, graus) {
  const t = rad(graus), c = Math.abs(Math.cos(t)), s = Math.abs(Math.sin(t));
  const { w: BW, h: BH } = caixa;
  const det = c * c - s * s;
  let a, b;
  if (Math.abs(det) > 0.3) { a = (BW * c - BH * s) / det; b = (BH * c - BW * s) / det; }
  if (!(a > 4 && b > 4)) { a = Math.hypot(BW, BH) * 0.8; b = Math.max(8, Math.min(BW, BH) * 0.45); }
  const cx = caixa.x + BW / 2, cy = caixa.y + BH / 2;
  return { x: cx - a / 2, y: cy - b / 2, w: a, h: b };
}

/**
 * Inclinação do texto original (graus, positivo = sentido horário), pelo perfil de projeção das letras:
 * no ângulo certo as letras se concentram em faixas (as linhas). Devolve { angulo, confianca } ou null.
 */
export function estimarRotacao(ctx, W, H, caixa) {
  let a;
  try { a = analisarTexto(ctx, W, H, caixa); } catch { return null; }
  if (!a?.ids?.size) return null;
  const { R, rot, ids } = a;
  let pts = [];
  for (let i = 0; i < rot.length; i++) if (rot[i] !== -1 && ids.has(rot[i])) pts.push(i % R.w, Math.floor(i / R.w));
  if (pts.length < 60) return null;
  if (pts.length > 12000) { const p = []; const passo = Math.ceil(pts.length / 12000) * 2; for (let i = 0; i < pts.length; i += passo) p.push(pts[i], pts[i + 1]); pts = p; }
  const n = pts.length / 2;
  const nitidez = (g) => {
    const t = rad(g), sn = Math.sin(t), cs = Math.cos(t);
    const conta = new Map();
    for (let k = 0; k < pts.length; k += 2) {
      const v = Math.round(-pts[k] * sn + pts[k + 1] * cs);
      conta.set(v, (conta.get(v) || 0) + 1);
    }
    let s = 0;
    for (const c of conta.values()) s += c * c;
    return s / n;
  };
  let melhor = 0, valor = nitidez(0);
  const base = valor;
  for (let g = -60; g <= 60; g += 2) { const v = nitidez(g); if (v > valor) { valor = v; melhor = g; } }
  for (let g = melhor - 2; g <= melhor + 2; g += 0.25) { const v = nitidez(g); if (v > valor) { valor = v; melhor = g; } }
  return { angulo: Math.round(melhor * 2) / 2, confianca: valor / base };
}

/**
 * Escreve as linhas já posicionadas. linhas: [{ texto, x, y, l, r }] (x = centro; l/r = limites da linha).
 * centro: ponto em volta do qual o bloco gira/inclina.
 */
export function desenharLinhas(ctx, linhas, b, { tam, centro, corTexto, corContorno, contornoAuto, destaque }) {
  const e = estilo(b);
  const comContorno = e.contorno === "sim" || (e.contorno === "auto" && contornoAuto);
  ctx.save();
  ctx.translate(centro.x, centro.y);
  if (e.rotacao) ctx.rotate(rad(e.rotacao));
  if (e.inclinacao) ctx.transform(1, 0, Math.tan(rad(-e.inclinacao)), 1, 0, 0);
  ctx.translate(-centro.x, -centro.y);
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(2, tam * (destaque ? 0.22 : 0.16) * (Number(e.espessura) || 1));
  ctx.strokeStyle = b.cor_contorno || corContorno;
  ctx.fillStyle = corTexto;
  const sombra = () => {
    if (!e.sombra) return;
    ctx.shadowColor = "rgba(0,0,0,0.55)";
    ctx.shadowBlur = tam * 0.18;
    ctx.shadowOffsetX = tam * 0.06; ctx.shadowOffsetY = tam * 0.08;
  };
  const semSombra = () => { ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0; };
  for (const l of linhas) {
    const largura = ctx.measureText(l.texto).width;
    const lim = { l: l.l ?? l.x - largura / 2, r: l.r ?? l.x + largura / 2 };
    const x = e.alinhamento === "esquerda" ? lim.l + largura / 2 : e.alinhamento === "direita" ? lim.r - largura / 2 : l.x;
    if (e.curva) desenharCurvo(ctx, l.texto, x, l.y, largura, e.curva, comContorno, sombra, semSombra);
    else {
      ctx.textAlign = "center";
      sombra();
      if (comContorno) { ctx.strokeText(l.texto, x, l.y); semSombra(); }
      ctx.fillText(l.texto, x, l.y);
      semSombra();
    }
  }
  ctx.restore();
}

// Texto em arco: curva > 0 = arco para cima (∩), < 0 = para baixo (∪). 100 = meia volta.
function desenharCurvo(ctx, texto, cx, cy, largura, curva, comContorno, sombra, semSombra) {
  const arco = (Math.abs(curva) / 100) * Math.PI;
  if (!largura || arco < 0.01) return;
  const raio = largura / arco, sinal = curva > 0 ? 1 : -1;
  const letras = [...texto];
  const larg = letras.map((ch) => ctx.measureText(ch).width);
  const total = larg.reduce((a, v) => a + v, 0) || 1;
  const fator = largura / total; // inclui o espaçamento entre letras
  let acc = 0;
  ctx.textAlign = "center";
  const passos = comContorno ? ["stroke", "fill"] : ["fill"];
  for (const passo of passos) {
    acc = 0;
    letras.forEach((ch, k) => {
      const meio = acc + (larg[k] * fator) / 2;
      acc += larg[k] * fator;
      const th = (meio - largura / 2) / raio;
      const x = cx + raio * Math.sin(th);
      const y = cy + sinal * raio * (1 - Math.cos(th)) - sinal * raio * (1 - Math.cos(arco / 2)) / 2;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(sinal * th);
      if (passo === "stroke" || !comContorno) sombra();
      if (passo === "stroke") ctx.strokeText(ch, 0, 0); else ctx.fillText(ch, 0, 0);
      semSombra();
      ctx.restore();
    });
  }
}
