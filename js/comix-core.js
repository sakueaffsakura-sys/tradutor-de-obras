// Núcleo compartilhado (botão de favorito e extensão): lê obra/capítulos do comix.to e monta ZIP.
// Arquivo sem import/export: funciona como script comum (extensão) e como módulo (import "./comix-core.js").
(() => {
  const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

  function lerSync(doc = document) {
    try { return JSON.parse(doc.getElementById("syncData")?.textContent || "{}"); } catch { return {}; }
  }
  function numeroDaUrl(url) {
    const m = String(url).match(/chapter-(\d+(?:\.\d+)?)/i);
    return m ? Number(m[1]) : null;
  }
  function tipoPagina(doc = document) {
    const s = lerSync(doc);
    if (s.page === "chapter" || doc.querySelector(".rpage-page")) return "capitulo";
    if (s.page === "overview" || doc.querySelector(".mpage__title")) return "obra";
    return null;
  }

  function dadosObra(doc = document) {
    const s = lerSync(doc);
    const q = (sel) => doc.querySelector(sel);
    const t = (sel) => (q(sel)?.textContent || "").replace(/\s+/g, " ").trim();
    const img = q(".mpage__poster img");
    let capa = img ? (img.currentSrc || img.src) : "";
    if (img?.srcset) {
      const p = img.srcset.split(",").map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
      if (p.length) capa = new URL(p[p.length - 1], location.href).href;
    }
    return {
      url: s.manga_url || location.href.split(/[?#]/)[0],
      titulo: s.name || t(".mpage__title"),
      titulo_local: t(".mpage__title"),
      alt: t(".mpage__alts-summary"),
      desc: q(".mpage__desc")?.innerText || "",
      tipo: t(".mpage__badge--type"),
      lang: t(".mpage__badge--lang"),
      capa,
      generos: [...doc.querySelectorAll(".mpage__details .mpage__chips a:not(.mpage__chip--tracker)")].map((a) => a.textContent.trim()).filter(Boolean),
    };
  }

  function capitulosVisiveis(doc = document) {
    const vistos = new Set();
    return [...doc.querySelectorAll(".mchap-item")].map((li) => {
      const a = li.querySelector("a.mchap-row__primary");
      if (!a) return null;
      const numero = numeroDaUrl(a.href);
      const grupo = (li.querySelector(".mchap-row__group span")?.textContent || "").trim();
      const marcado = numero != null && !vistos.has(numero);
      if (numero != null) vistos.add(numero);
      return { url: a.href, numero, grupo, marcado };
    }).filter((c) => c && c.numero != null);
  }

  // Abre o capítulo (a própria página, ou um iframe escondido do mesmo site).
  async function abrirCapitulo(url) {
    if (url.split("#")[0] === location.href.split("#")[0] && document.querySelector(".rpage-page")) return { doc: document, fechar: () => {} };
    const f = document.createElement("iframe");
    f.style.cssText = "position:fixed;left:0;top:0;width:420px;height:760px;opacity:0.01;pointer-events:none;z-index:-1;border:0";
    f.src = url;
    document.body.append(f);
    await new Promise((ok, falha) => { f.onload = ok; setTimeout(() => falha(new Error("O capítulo demorou demais para abrir.")), 45000); });
    return { doc: f.contentDocument, fechar: () => f.remove() };
  }

  // Rola o leitor para ele carregar todas as páginas e devolve os endereços das imagens, em ordem.
  async function coletarImagens(doc, aoAndar) {
    for (let i = 0; i < 60 && !doc.querySelector(".rpage-page"); i++) await esperar(500);
    const paginas = [...doc.querySelectorAll(".rpage-page")];
    if (!paginas.length) throw new Error("Não encontrei as páginas do capítulo. Use o modo de leitura em tira longa (long strip).");
    const urls = new Array(paginas.length).fill(null);
    const pegar = (p) => { const img = p.querySelector("img"); const u = img && (img.currentSrc || img.src); return u || null; };
    for (let i = 0; i < paginas.length; i++) {
      paginas[i].scrollIntoView({ block: "center" });
      await esperar(350);
      for (let t = 0; t < 40 && !(urls[i] = pegar(paginas[i])); t++) await esperar(300);
      aoAndar?.(i + 1, paginas.length);
    }
    for (let volta = 0; volta < 2 && urls.some((u) => !u); volta++) {
      for (let i = 0; i < paginas.length; i++) {
        if (urls[i]) continue;
        paginas[i].scrollIntoView({ block: "start" });
        await esperar(1200);
        for (let t = 0; t < 50 && !(urls[i] = pegar(paginas[i])); t++) await esperar(400);
      }
    }
    if (doc === document) window.scrollTo(0, 0);
    const faltando = urls.filter((u) => !u).length;
    if (faltando) throw new Error(`${faltando} página(s) não carregaram. Tente de novo.`);
    return urls;
  }

  const ACEITOS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
  function tipoPorBytes(b) {
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
    if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
    if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
    return "";
  }

  // Baixa uma imagem (com novas tentativas). converter=true transforma AVIF etc. em JPEG.
  async function baixarImagem(url, converter = true) {
    let erro;
    for (let t = 0; t < 3; t++) {
      try {
        const r = await fetch(url, { referrerPolicy: "no-referrer" });
        if (!r.ok) throw new Error(`imagem ${r.status}`);
        let blob = await r.blob();
        let tipo = ACEITOS[blob.type] ? blob.type : tipoPorBytes(new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
        if (!tipo && converter) {
          const bmp = await createImageBitmap(blob);
          const c = document.createElement("canvas");
          c.width = bmp.width; c.height = bmp.height;
          c.getContext("2d").drawImage(bmp, 0, 0);
          blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.93));
          tipo = "image/jpeg";
        }
        const ext = ACEITOS[tipo] || (blob.type.split("/")[1] || "img").replace("jpeg", "jpg");
        return { blob: new Blob([blob], { type: tipo || blob.type }), ext };
      } catch (e) { erro = e; await esperar(1500 * (t + 1)); }
    }
    throw erro;
  }

  // ----- ZIP (sem compressão: imagens já são comprimidas) -----
  const TABELA = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = TABELA[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function dataDos(d) {
    return {
      hora: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      dia: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    };
  }
  class Zip {
    constructor() { this.partes = []; this.central = []; this.tamanho = 0; this.qtd = 0; this.centralTam = 0; }
    async adicionar(nome, dados) {
      const blob = dados instanceof Blob ? dados : new Blob([dados]);
      const u8 = new Uint8Array(await blob.arrayBuffer());
      const nb = new TextEncoder().encode(nome);
      const crc = crc32(u8);
      const { hora, dia } = dataDos(new Date());
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, hora, true); h.setUint16(12, dia, true); h.setUint32(14, crc, true);
      h.setUint32(18, u8.length, true); h.setUint32(22, u8.length, true); h.setUint16(26, nb.length, true); h.setUint16(28, 0, true);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
      c.setUint16(12, hora, true); c.setUint16(14, dia, true); c.setUint32(16, crc, true);
      c.setUint32(20, u8.length, true); c.setUint32(24, u8.length, true); c.setUint16(28, nb.length, true);
      c.setUint32(42, this.tamanho, true);
      this.partes.push(h.buffer, nb, blob);
      this.central.push(c.buffer, nb);
      this.centralTam += 46 + nb.length;
      this.tamanho += 30 + nb.length + u8.length;
      this.qtd++;
    }
    gerar() {
      const e = new DataView(new ArrayBuffer(22));
      e.setUint32(0, 0x06054b50, true);
      e.setUint16(8, this.qtd, true); e.setUint16(10, this.qtd, true);
      e.setUint32(12, this.centralTam, true); e.setUint32(16, this.tamanho, true);
      return new Blob([...this.partes, ...this.central, e.buffer], { type: "application/zip" });
    }
  }

  function salvarArquivo(blob, nome) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = nome; a.style.display = "none";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }

  const limparNome = (s) => String(s || "obra").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "obra";
  const numFmt = (n) => { const [i, d] = String(n).split("."); return i.padStart(4, "0") + (d ? "." + d : ""); };
  const xml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function comicInfo({ serie, numero, url, paginas }) {
    return `<?xml version="1.0" encoding="utf-8"?>\n<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n  <Series>${xml(serie)}</Series>\n  <Number>${xml(numero)}</Number>\n  <PageCount>${paginas}</PageCount>\n  <Web>${xml(url)}</Web>\n</ComicInfo>\n`;
  }

  // Baixa vários capítulos e gera ZIP(s). Cada capítulo vira uma pasta com ComicInfo.xml.
  // Se passar de ~limiteMB, salva em partes.
  async function baixarZip(urls, { seguir = 0, log, parar, limiteMB = 300, umPorCapitulo = false } = {}) {
    const fila = [...urls];
    let restantes = seguir;
    let zip = new Zip(), parte = 1, serie = "", caps = [], ok = 0, erros = 0;
    const fechar = () => {
      if (!zip.qtd) return;
      const faixa = caps.length === 1 ? `Cap ${caps[0]}` : `Caps ${caps[0]}-${caps[caps.length - 1]}`;
      const nome = `${limparNome(serie)} - ${faixa}${!umPorCapitulo && (parte > 1 || fila.length) ? ` (parte ${parte})` : ""}.${caps.length === 1 ? "cbz" : "zip"}`;
      salvarArquivo(zip.gerar(), nome);
      log?.(`💾 Salvo: ${nome} (${(zip.tamanho / 1048576).toFixed(1)} MB)`);
      zip = new Zip(); caps = []; parte++;
    };
    const vistos = new Set();
    while (fila.length && !parar?.()) {
      const url = fila.shift();
      const { doc, fechar: fecharCap } = await abrirCapitulo(url).catch((e) => ({ erro: e }));
      if (!doc) { erros++; log?.(`✖ Não abriu ${url}`); continue; }
      try {
        const s = lerSync(doc);
        const numero = s.number ?? numeroDaUrl(url);
        serie = serie || s.name || "obra";
        if (vistos.has(numero)) { log?.(`Cap. ${numero}: repetido, pulado.`); }
        else {
          vistos.add(numero);
          log?.(`Cap. ${numero}: carregando páginas…`);
          const imagens = await coletarImagens(doc, (i, t) => log?.(`Cap. ${numero}: carregando ${i}/${t}`, true));
          const pasta = umPorCapitulo || urls.length + seguir === 1 ? "" : `${limparNome(serie)} - Chapter ${numFmt(numero)}/`;
          for (let i = 0; i < imagens.length; i++) {
            if (parar?.()) break;
            const { blob, ext } = await baixarImagem(imagens[i]);
            await zip.adicionar(`${pasta}${String(i + 1).padStart(3, "0")}.${ext}`, blob);
            log?.(`Cap. ${numero}: baixando ${i + 1}/${imagens.length}`, true);
          }
          await zip.adicionar(`${pasta}ComicInfo.xml`, new TextEncoder().encode(comicInfo({ serie, numero, url: url.split(/[?#]/)[0], paginas: imagens.length })));
          caps.push(numero); ok++;
          log?.(`✔ Cap. ${numero}: ${imagens.length} páginas.`);
          if (umPorCapitulo || zip.tamanho > limiteMB * 1048576) fechar();
        }
        if (restantes > 0 && s.next_chapter_url) { fila.push(s.next_chapter_url); restantes--; }
      } catch (e) { erros++; log?.(`✖ ${e.message}`); }
      finally { fecharCap(); }
      if (fila.length && !parar?.()) await esperar(2000);
    }
    fechar();
    log?.(`Terminado: ${ok} capítulo(s)${erros ? `, ${erros} com erro` : ""}.`);
    return { ok, erros };
  }

  globalThis.TDOCore = {
    esperar, lerSync, numeroDaUrl, tipoPagina, dadosObra, capitulosVisiveis,
    abrirCapitulo, coletarImagens, baixarImagem, Zip, crc32, salvarArquivo, baixarZip,
  };
})();
