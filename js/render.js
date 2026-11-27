// Desenha a tradução por cima da página (canvas) para gerar a imagem final.

export const FONTE = '"Comic Neue", "Comic Sans MS", system-ui, sans-serif';
export const FONTE_SFX = '"Bangers", "Impact", system-ui, sans-serif';

function quebrarLinhas(ctx, texto, larguraMax) {
  const linhas = [];
  for (const paragrafo of String(texto).split(/\n/)) {
    const palavras = paragrafo.split(/\s+/).filter(Boolean);
    let atual = "";
    for (let p of palavras) {
      // palavra maior que a caixa: quebra por letras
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

export function ajustarTexto(ctx, texto, w, h, familia, escala = 1, negrito = true) {
  const max = Math.max(10, Math.min(h * 0.55, w * 0.35) * escala);
  let tam = max, linhas = [];
  for (; tam >= 8; tam -= Math.max(1, tam * 0.06)) {
    ctx.font = `${negrito ? "700 " : ""}${tam}px ${familia}`;
    linhas = quebrarLinhas(ctx, texto, w);
    if (linhas.length * tam * 1.12 <= h) break;
  }
  return { tam, linhas };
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

export async function carregarFontes() {
  try {
    await Promise.all([
      document.fonts.load(`700 24px "Comic Neue"`),
      document.fonts.load(`24px "Bangers"`),
    ]);
  } catch { /* segue com a fonte reserva */ }
}

export async function renderizar(img, baloes, opcoes = {}) {
  await carregarFontes();
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0, W, H);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const b of baloes) {
    const texto = opcoes.maiusculas ? String(b.traducao || "").toUpperCase() : String(b.traducao || "");
    if (!texto.trim()) continue;
    const x = (b.x / 100) * W, y = (b.y / 100) * H, w = (b.w / 100) * W, h = (b.h / 100) * H;
    const sfx = b.tipo === "sfx";
    const cobrir = b.fundo ?? !sfx;

    if (cobrir) {
      const pad = Math.min(w, h) * 0.06;
      ctx.fillStyle = b.cor_fundo || "#ffffff";
      retanguloArredondado(ctx, x - pad, y - pad, w + pad * 2, h + pad * 2, Math.min(w, h) * 0.25);
      ctx.fill();
    }

    const familia = sfx ? FONTE_SFX : FONTE;
    const { tam, linhas } = ajustarTexto(ctx, texto, w * 0.94, h * 0.94, familia, b.escala || 1, !sfx);
    ctx.font = `${sfx ? "" : "700 "}${tam}px ${familia}`;
    const alturaLinha = tam * 1.12;
    const inicio = y + h / 2 - ((linhas.length - 1) * alturaLinha) / 2;
    linhas.forEach((linha, i) => {
      const ly = inicio + i * alturaLinha;
      if (sfx || !cobrir) {
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(2, tam * 0.18);
        ctx.strokeStyle = "#ffffff";
        ctx.strokeText(linha, x + w / 2, ly);
      }
      ctx.fillStyle = b.cor_texto || "#111111";
      ctx.fillText(linha, x + w / 2, ly);
    });
  }
  return c;
}

export function canvasParaBlob(canvas, tipo = "image/jpeg", qualidade = 0.93) {
  return new Promise((ok, falha) => canvas.toBlob((b) => (b ? ok(b) : falha(new Error("Falha ao gerar imagem"))), tipo, qualidade));
}
