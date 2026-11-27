// Importação: capítulos a partir de CBZ/ZIP e dados da obra a partir do comix.to.
import { lerZip } from "./zip.js";

const IMG = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
const LIXO = /(^|\/)(__MACOSX|\.)/;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const base = (nome) => nome.replace(/\/$/, "").split("/").pop().replace(/\.(cbz|zip)$/i, "");
const pasta = (nome) => nome.includes("/") ? nome.slice(0, nome.lastIndexOf("/")) : "";

export function numeroDoNome(nome) {
  const m = nome.match(/(?:chapter|cap[ií]tulo|chap|ch|cap|ep(?:is[oó]dio)?|#)[\s._-]*0*(\d+(?:[.,]\d+)?)/i);
  if (m) return Number(m[1].replace(",", "."));
  const todos = [...nome.matchAll(/\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
  return todos.length ? todos[todos.length - 1] : null;
}

function lerComicInfo(xml) {
  try {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const t = (tag) => doc.getElementsByTagName(tag)[0]?.textContent?.trim() || "";
    const num = t("Number");
    return { serie: t("Series"), numero: num !== "" && !isNaN(Number(num)) ? Number(num) : null, titulo: t("Title") };
  } catch { return {}; }
}

// Lê um ZIP de imagens (um capítulo, ou vários capítulos em pastas).
async function capitulosDoZip(blob, nomeArquivo) {
  const entradas = (await lerZip(blob)).filter((e) => !e.pasta && !LIXO.test(e.nome));
  const caps = [];

  // ZIP com vários CBZ/ZIP dentro (pacote de capítulos)
  for (const e of entradas.filter((x) => /\.(cbz|zip)$/i.test(x.nome)).sort((a, b) => natural(a.nome, b.nome))) {
    caps.push(...(await capitulosDoZip(await e.blob(), base(e.nome))));
  }

  const imagens = entradas.filter((e) => IMG.test(e.nome));
  if (!imagens.length) return caps;

  const infos = {};
  for (const e of entradas.filter((x) => /comicinfo\.xml$/i.test(x.nome))) {
    infos[pasta(e.nome)] = lerComicInfo(await (await e.blob()).text());
  }

  const grupos = new Map();
  for (const e of imagens) {
    const p = pasta(e.nome);
    if (!grupos.has(p)) grupos.set(p, []);
    grupos.get(p).push(e);
  }
  const chaves = [...grupos.keys()].sort(natural);
  for (const chave of chaves) {
    const paginas = grupos.get(chave).sort((a, b) => natural(a.nome, b.nome));
    const nome = chaves.length === 1 ? nomeArquivo : base(chave) || nomeArquivo;
    const info = infos[chave] || (chaves.length === 1 ? infos[""] : null) || {};
    caps.push({
      nome,
      numero: info.numero ?? numeroDoNome(nome),
      titulo: info.titulo || "",
      serie: info.serie || "",
      paginas: paginas.map((e) => ({ nome: e.nome, obter: e.blob })),
    });
  }
  return caps;
}

export async function analisarArquivos(arquivos, progresso) {
  const lista = [...arquivos].sort((a, b) => natural(a.name, b.name));
  const soltas = lista.filter((f) => IMG.test(f.name));
  const zips = lista.filter((f) => !IMG.test(f.name));
  const caps = [];
  for (let i = 0; i < zips.length; i++) {
    progresso?.(i + 1, zips.length, zips[i].name);
    caps.push(...(await capitulosDoZip(zips[i], base(zips[i].name))));
  }
  if (soltas.length) {
    caps.push({ nome: "Imagens soltas", numero: null, titulo: "", serie: "", paginas: soltas.map((f) => ({ nome: f.name, obter: async () => f })) });
  }
  return caps.filter((c) => c.paginas.length);
}

// Converte formatos que a OpenAI não aceita (AVIF, BMP) para JPEG.
export async function prepararImagem(blob, nome) {
  const ext = (nome.match(/\.([a-z0-9]+)$/i)?.[1] || "jpg").toLowerCase();
  const tipos = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
  if (tipos[ext]) return { blob: blob.type ? blob : new Blob([blob], { type: tipos[ext] }), ext: ext === "jpeg" ? "jpg" : ext, tipo: tipos[ext] };
  const bmp = await createImageBitmap(blob);
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  c.getContext("2d").drawImage(bmp, 0, 0);
  const jpg = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.93));
  return { blob: jpg, ext: "jpg", tipo: "image/jpeg" };
}

// ---------- comix.to ----------
const TIPO = { MANHWA: "manhwa", MANGA: "manga", "MANGÁ": "manga", MANHUA: "manhua", WEBTOON: "manhwa" };
const LINGUA = { KO: "Coreano", JA: "Japonês", JP: "Japonês", ZH: "Chinês", CN: "Chinês", EN: "Inglês", ES: "Espanhol", ID: "Indonésio", FR: "Francês" };

export function normalizarObraComix(o) {
  const tipoTxt = String(o.tipo || "").trim().toUpperCase();
  const lang = String(o.lang || "").trim().toUpperCase();
  return {
    titulo: (o.titulo || o.titulo_local || "").trim(),
    titulo_alternativo: [o.titulo_local !== o.titulo ? o.titulo_local : "", o.alt].filter(Boolean).join(" / ").slice(0, 500) || null,
    tipo: TIPO[tipoTxt] || (tipoTxt ? "comic" : "manhwa"),
    idioma_origem: LINGUA[lang] || "auto",
    descricao: (o.desc || "").replace(/\s+\n/g, "\n").trim().slice(0, 4000) || null,
    capa_url: o.capa || null,
    fonte_url: o.url || null,
    generos: (o.generos || []).slice(0, 20),
  };
}

// Mesmo que o botão de favorito faz, mas a partir do HTML colado da página da obra.
export function obraDoHtml(html, urlInformada = "") {
  const doc = new DOMParser().parseFromString(html, "text/html");
  let sync = {};
  try { sync = JSON.parse(doc.getElementById("syncData")?.textContent || "{}"); } catch { /* sem dados */ }
  const t = (s) => (doc.querySelector(s)?.textContent || "").replace(/\s+/g, " ").trim();
  const img = doc.querySelector(".mpage__poster img");
  let capa = "";
  if (img) {
    const set = (img.getAttribute("srcset") || "").split(",").map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
    capa = set[set.length - 1] || img.getAttribute("src") || "";
  }
  const baseUrl = sync.base_url || "https://comix.to";
  if (capa && capa.startsWith("/")) capa = baseUrl + capa;
  return normalizarObraComix({
    url: sync.manga_url || urlInformada,
    titulo: sync.name || t(".mpage__title"),
    titulo_local: t(".mpage__title"),
    alt: t(".mpage__alts-summary"),
    desc: doc.querySelector(".mpage__desc")?.innerText || t(".mpage__desc"),
    tipo: t(".mpage__badge--type"),
    lang: t(".mpage__badge--lang"),
    capa,
    generos: [...doc.querySelectorAll(".mpage__details .mpage__chips a:not(.mpage__chip--tracker)")].map((a) => a.textContent.trim()).filter(Boolean),
  });
}

export function codificar(obj) {
  return btoa(unescape(encodeURIComponent(JSON.stringify(obj)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodificar(txt) {
  const b = txt.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(decodeURIComponent(escape(atob(b + "===".slice((b.length + 3) % 4)))));
}

// Código do botão de favorito (bookmarklet). Roda na página da obra no comix.to.
export function bookmarklet(site) {
  const codigo = `(()=>{const S=${JSON.stringify(site)};let d={};try{d=JSON.parse(document.getElementById('syncData').textContent)}catch(e){}
const q=s=>document.querySelector(s),t=s=>((q(s)||{}).textContent||'').replace(/\\s+/g,' ').trim();
if(!q('.mpage__title')&&!d.name){alert('Abra a página da OBRA no comix.to (não a do capítulo) e toque de novo.');return}
const i=q('.mpage__poster img');let c=i?(i.currentSrc||i.src):'';if(i&&i.srcset){const p=i.srcset.split(',').map(x=>x.trim().split(/\\s+/)[0]);c=new URL(p[p.length-1],location.href).href}
const o={url:d.manga_url||location.href.split('?')[0],titulo:d.name||t('.mpage__title'),titulo_local:t('.mpage__title'),alt:t('.mpage__alts-summary'),desc:(q('.mpage__desc')||{}).innerText||'',tipo:t('.mpage__badge--type'),lang:t('.mpage__badge--lang'),capa:c,generos:[...document.querySelectorAll('.mpage__details .mpage__chips a:not(.mpage__chip--tracker)')].map(a=>a.textContent.trim()).slice(0,20)};
const b=btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');location.href=S+'#/importar/'+b})()`;
  return "javascript:" + codigo.replace(/\n/g, "");
}
