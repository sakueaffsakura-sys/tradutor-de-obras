// Redesenho da arte com a IA de imagem: onde o texto está sobre o desenho (não num balão liso),
// recorta a região, marca a área das letras numa máscara e pede à IA para redesenhar só ali.
// O resultado volta como um "remendo" PNG que o render desenha por cima da página original.
import { caixaTexto } from "./render.js";
import { analisarTexto } from "./limpeza.js";

const limitar = (v, a, b) => Math.max(a, Math.min(b, v));

function canvasDe(img) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  return { c, ctx, W, H };
}

// Identifica a caixa de texto do balão: se ela mudar, o remendo antigo não serve mais.
export function chaveRepintura(b) {
  const r = (v) => Math.round((Number(v) || 0) * 10);
  return [r(b.tx ?? b.x), r(b.ty ?? b.y), r(b.tw || b.w), r(b.th || b.h), r(b.repintar_maior || 0)].join(".");
}

// Área (em pixels) que a IA deve redesenhar: as letras de verdade + folga para contorno de SFX.
function areaDasLetras(ctx, W, H, b) {
  const t = caixaTexto(b, W, H);
  let u = t, folga = Math.max(6, Math.min(t.w, t.h) * 0.12);
  try {
    const a = analisarTexto(ctx, W, H, t);
    if (a?.uniao) {
      const x0 = Math.min(t.x, a.uniao.x), y0 = Math.min(t.y, a.uniao.y);
      u = { x: x0, y: y0, w: Math.max(t.x + t.w, a.uniao.x + a.uniao.w) - x0, h: Math.max(t.y + t.h, a.uniao.y + a.uniao.h) - y0 };
      folga = Math.max(folga, (a.alturaLetra || 10) * 0.35);
    }
  } catch { /* usa a caixa */ }
  // a caixa da IA costuma cortar a primeira/última letra e o contorno do efeito sonoro: folga generosa
  folga = Math.max(folga, 10, Math.min(u.w, u.h) * 0.3) * (1 + 0.6 * (b.repintar_maior || 0));
  const fx = folga + u.w * 0.08;
  const x = limitar(u.x - fx, 0, W - 1), y = limitar(u.y - folga, 0, H - 1);
  return { x, y, w: limitar(u.x + u.w + fx, 1, W) - x, h: limitar(u.y + u.h + folga, 1, H) - y };
}

function caminhoArredondado(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Monta o recorte + máscara para mandar à IA. */
export function prepararRepintura(img, b) {
  const { ctx, W, H } = canvasDe(img);
  const m = areaDasLetras(ctx, W, H, b);
  // contexto em volta (a IA precisa ver o desenho ao redor para continuar os traços)
  const margem = Math.max(48, Math.max(m.w, m.h) * 0.6);
  const x = Math.floor(limitar(m.x - margem, 0, W - 1)), y = Math.floor(limitar(m.y - margem, 0, H - 1));
  const corte = { x, y, w: Math.ceil(limitar(m.x + m.w + margem, 1, W)) - x, h: Math.ceil(limitar(m.y + m.h + margem, 1, H)) - y };
  const lado = Math.max(corte.w, corte.h);
  const s = lado < 1024 ? 1024 / lado : lado > 1536 ? 1536 / lado : 1;
  const cw = Math.round(corte.w * s), ch = Math.round(corte.h * s);
  const ci = document.createElement("canvas");
  ci.width = cw; ci.height = ch;
  const ictx = ci.getContext("2d");
  ictx.imageSmoothingQuality = "high";
  ictx.drawImage(img, corte.x, corte.y, corte.w, corte.h, 0, 0, cw, ch);
  // máscara: opaca = manter; transparente = redesenhar
  const cm = document.createElement("canvas");
  cm.width = cw; cm.height = ch;
  const mctx = cm.getContext("2d");
  mctx.fillStyle = "#000"; mctx.fillRect(0, 0, cw, ch);
  mctx.globalCompositeOperation = "destination-out";
  caminhoArredondado(mctx, (m.x - corte.x) * s, (m.y - corte.y) * s, m.w * s, m.h * s, Math.min(m.w, m.h) * s * 0.2);
  mctx.fill();
  return {
    imagem: ci.toDataURL("image/jpeg", 0.95),
    mascara: cm.toDataURL("image/png"),
    corte, area: m,
  };
}

function carregarDataUrl(url) {
  return new Promise((ok, erro) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => erro(new Error("A imagem redesenhada não abriu."));
    i.src = url;
  });
}

/** Junta a resposta da IA com o original (só dentro da área, com borda suave). Devolve { blob, x, y, w, h }. */
export async function montarRemendo(img, prep, resultado) {
  const ia = await carregarDataUrl(resultado);
  const { corte, area } = prep;
  const pena = Math.max(4, Math.min(area.w, area.h) * 0.04);
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const x = Math.floor(limitar(area.x - pena * 2, corte.x, corte.x + corte.w));
  const y = Math.floor(limitar(area.y - pena * 2, corte.y, corte.y + corte.h));
  const w = Math.ceil(Math.min(area.x + area.w + pena * 2, corte.x + corte.w, W)) - x;
  const h = Math.ceil(Math.min(area.y + area.h + pena * 2, corte.y + corte.h, H)) - y;
  // resultado da IA na escala da página, só o pedaço do remendo
  const cia = document.createElement("canvas");
  cia.width = w; cia.height = h;
  const ictx = cia.getContext("2d");
  ictx.imageSmoothingQuality = "high";
  const sx = ia.naturalWidth / corte.w, sy = ia.naturalHeight / corte.h;
  ictx.drawImage(ia, (x - corte.x) * sx, (y - corte.y) * sy, w * sx, h * sy, 0, 0, w, h);
  // máscara suave
  const cm = document.createElement("canvas");
  cm.width = w; cm.height = h;
  const mctx = cm.getContext("2d");
  if ("filter" in mctx) mctx.filter = `blur(${pena / 2}px)`;
  mctx.fillStyle = "#fff";
  caminhoArredondado(mctx, area.x - x - pena / 2, area.y - y - pena / 2, area.w + pena, area.h + pena, Math.min(area.w, area.h) * 0.2);
  mctx.fill();
  ictx.globalCompositeOperation = "destination-in";
  ictx.drawImage(cm, 0, 0);
  // remendo final = original + IA por cima
  const out = document.createElement("canvas");
  out.width = w; out.height = h;
  const octx = out.getContext("2d");
  octx.drawImage(img, x, y, w, h, 0, 0, w, h);
  octx.drawImage(cia, 0, 0);
  const blob = await new Promise((ok) => out.toBlob(ok, "image/png"));
  if (!blob) throw new Error("Não deu para gerar o remendo.");
  return { blob, x, y, w, h };
}
