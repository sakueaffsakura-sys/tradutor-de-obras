// Gerenciador de fontes: carrega só as fontes que a página precisa.
// 1º tenta a cópia guardada no repositório (pasta fonts/); se não existir, baixa do Google Fonts
// e guarda no cache do navegador para as próximas vezes.

const BASE = new URL("../fonts/", import.meta.url).href;

export const FONTES = {
  "TDO Comic": { rotulo: "Comic (fala)", arquivo: "ComicNeue-Bold.woff", peso: "700" },
  "TDO Comic Itálico": { rotulo: "Comic itálico (pensamento)", arquivo: "ComicNeue-BoldItalic.woff", peso: "700", estilo: "italic" },
  "TDO Comic Leve": { rotulo: "Comic leve", arquivo: "ComicNeue-Regular.woff", peso: "400" },
  "TDO Bangers": { rotulo: "Bangers (onomatopeia)", arquivo: "Bangers-Regular.woff", peso: "400" },
  "TDO Luckiest": { rotulo: "Luckiest Guy (grito)", arquivo: "LuckiestGuy-Regular.woff", peso: "400" },
  "TDO Patrick": { rotulo: "Patrick Hand (manuscrita)", arquivo: "PatrickHand-Regular.woff", peso: "400" },
  "TDO Kalam": { rotulo: "Kalam (bilhete/narração)", arquivo: "Kalam-Bold.woff", peso: "700" },
  "TDO Marker": { rotulo: "Permanent Marker (placa)", arquivo: "PermanentMarker-Regular.woff", peso: "400" },
  "TDO Noto": { rotulo: "Noto Sans (limpa)", arquivo: "NotoSans-Bold.woff", peso: "700" },
};

export const FONTE_POR_TIPO = {
  fala: "TDO Comic",
  grito: "TDO Luckiest",
  pensamento: "TDO Comic Itálico",
  narracao: "TDO Comic",
  placa: "TDO Noto",
  sfx: "TDO Bangers",
};

const RESERVA = `"TDO Noto", "Comic Sans MS", system-ui, sans-serif`;
const carregadas = new Map();

export function familiaCss(nome) {
  return `"${nome}", ${RESERVA}`;
}

export function fonteDoBalao(b, fontePadraoObra) {
  if (b.fonte) return b.fonte;
  if (fontePadraoObra && (b.tipo === "fala" || b.tipo === "narracao" || !b.tipo)) return fontePadraoObra;
  return FONTE_POR_TIPO[b.tipo] || FONTE_POR_TIPO.fala;
}

async function baixarComCache(url) {
  try {
    if ("caches" in window) {
      const cache = await caches.open("tdo-fontes-v1");
      const salvo = await cache.match(url);
      if (salvo) return await salvo.arrayBuffer();
      const r = await fetch(url);
      if (!r.ok) throw new Error(`fonte ${r.status}`);
      await cache.put(url, r.clone());
      return await r.arrayBuffer();
    }
  } catch { /* sem cache: baixa direto */ }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fonte ${r.status}`);
  return r.arrayBuffer();
}

// Fonte que não está no repositório: busca no Google Fonts pelo nome (ex.: "Google: Roboto").
async function carregarGoogle(nome) {
  const familia = nome.replace(/^Google:\s*/i, "").trim();
  const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(familia).replace(/%20/g, "+")}:wght@400;700&display=swap`)).text();
  const blocos = [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map((m) => m[1]);
  for (const bloco of blocos) {
    const url = bloco.match(/url\(([^)]+)\)/)?.[1];
    const peso = bloco.match(/font-weight:\s*(\d+)/)?.[1] || "400";
    const range = bloco.match(/unicode-range:\s*([^;]+);/)?.[1];
    if (!url) continue;
    const ff = new FontFace(nome, await baixarComCache(url), { weight: peso, ...(range ? { unicodeRange: range } : {}) });
    await ff.load();
    document.fonts.add(ff);
  }
}

export async function carregarFonte(nome) {
  if (!nome) return;
  if (carregadas.has(nome)) return carregadas.get(nome);
  const p = (async () => {
    try {
      const f = FONTES[nome];
      if (f) {
        const ff = new FontFace(nome, await baixarComCache(BASE + f.arquivo), { weight: f.peso || "400", style: f.estilo || "normal" });
        await ff.load();
        document.fonts.add(ff);
      } else if (/^Google:/i.test(nome)) {
        await carregarGoogle(nome);
      }
    } catch (e) {
      console.warn("Fonte não carregou:", nome, e);
    }
  })();
  carregadas.set(nome, p);
  return p;
}

export async function carregarFontesUsadas(baloes, fontePadraoObra) {
  const nomes = new Set(["TDO Noto"]);
  for (const b of baloes || []) nomes.add(fonteDoBalao(b, fontePadraoObra));
  await Promise.all([...nomes].map(carregarFonte));
}

export function opcoesFontes() {
  return Object.entries(FONTES).map(([nome, f]) => ({ nome, rotulo: f.rotulo }));
}
