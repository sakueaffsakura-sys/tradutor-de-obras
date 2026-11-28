// Roda DENTRO da página do comix.to (carregado pelo botão de favorito).
// Lê a obra e os capítulos que o próprio site mostra no seu navegador e envia para o Tradutor de Obras.
import { normalizarObraComix } from "./importar.js";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";
import "./comix-core.js";

const C = globalThis.TDOCore;

const FN = `${SUPABASE_URL}/functions/v1/tradutor`;
const SITE = new URL("../", import.meta.url).href;
const TOKEN = window.__TDO_TOKEN;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));


async function api(acao, dados = {}) {
  const r = await fetch(FN, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
    body: JSON.stringify({ acao, token: TOKEN, ...dados }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.erro) throw new Error(j.erro || `Erro ${r.status}`);
  return j;
}

const lerSync = C.lerSync, numeroDaUrl = C.numeroDaUrl, capitulosVisiveis = C.capitulosVisiveis;
const abrirCapitulo = C.abrirCapitulo, coletarImagens = C.coletarImagens;
const obraDaPagina = (doc = document) => normalizarObraComix(C.dadosObra(doc));
const baixarImagem = async (u) => (await C.baixarImagem(u)).blob;

async function enviarPagina(capituloId, ordem, blob) {
  for (let t = 0; t < 3; t++) {
    const r = await fetch(FN, {
      method: "POST",
      headers: { "Content-Type": blob.type, apikey: SUPABASE_KEY, "x-token": TOKEN, "x-capitulo": capituloId, "x-ordem": String(ordem) },
      body: blob,
    });
    if (r.ok) return;
    const j = await r.json().catch(() => ({}));
    if (r.status < 500 || t === 2) throw new Error(j.erro || `Erro ${r.status} ao enviar página ${ordem}`);
    await esperar(2000 * (t + 1));
  }
}

async function importarCapitulo(url, { substituir, log, parar }) {
  const { doc, fechar } = await abrirCapitulo(url);
  try {
    const s = lerSync(doc);
    const numero = s.number ?? numeroDaUrl(url);
    log(`Cap. ${numero}: carregando páginas…`);
    const imagens = await coletarImagens(doc, (i, t) => log(`Cap. ${numero}: carregando ${i}/${t}`, true));
    const obra = normalizarObraComix({ url: s.manga_url, titulo: s.name });
    const r = await api("importar_capitulo", { obra, numero, total: imagens.length, fonte_url: url.split(/[?#]/)[0], substituir });
    if (r.pular) { log(`Cap. ${numero}: já estava no Tradutor (pulado).`); return { obra_id: r.obra_id, prox: s.next_chapter_url, pulado: true }; }
    const ja = new Set(r.existentes || []);
    const fila = imagens.map((u, i) => ({ u, ordem: i + 1 })).filter((x) => !ja.has(x.ordem));
    let feitas = imagens.length - fila.length;
    const trabalhador = async () => {
      while (fila.length && !parar()) {
        const { u, ordem } = fila.shift();
        await enviarPagina(r.capitulo_id, ordem, await baixarImagem(u));
        feitas++;
        log(`Cap. ${numero}: enviando ${feitas}/${imagens.length}`, true);
      }
    };
    await Promise.all([trabalhador(), trabalhador()]);
    if (parar()) throw new Error("Parado.");
    log(`✔ Cap. ${numero}: ${imagens.length} páginas enviadas.`);
    return { obra_id: r.obra_id, prox: s.next_chapter_url };
  } finally { fechar(); }
}

// ----- painel -----
function iniciar() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483647";
  const raiz = host.attachShadow({ mode: "open" });
  raiz.innerHTML = `
  <style>
    *{box-sizing:border-box;font-family:system-ui,-apple-system,Roboto,sans-serif}
    .p{margin:0 auto;max-width:520px;background:#1f1d25;color:#f2eee6;border:2px solid #ff4d5e;border-bottom:0;border-radius:16px 16px 0 0;padding:12px 14px 14px;box-shadow:0 -6px 30px #000a;max-height:78vh;display:flex;flex-direction:column;gap:8px}
    .topo{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .topo b{font-size:15px}.x{background:none;border:0;color:#a39fae;font-size:22px;padding:0 4px}
    .sub{color:#a39fae;font-size:12px;margin:0}
    button.b{background:#2a2731;color:#f2eee6;border:2px solid #3a3644;border-radius:10px;padding:9px 12px;font-weight:600;font-size:14px}
    button.p1{background:#ff4d5e;border-color:#ff4d5e;color:#fff}
    button:disabled{opacity:.5}
    .linha{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
    .lista{overflow:auto;max-height:30vh;display:flex;flex-direction:column;gap:4px;background:#111014;border-radius:10px;padding:6px}
    .lista label{display:flex;gap:8px;align-items:center;font-size:13px;padding:4px}
    .lista small{color:#a39fae}
    input[type=number]{width:70px;background:#111014;color:#fff;border:2px solid #3a3644;border-radius:8px;padding:6px}
    input[type=checkbox]{width:18px;height:18px;accent-color:#ff4d5e}
    .log{background:#111014;border-radius:10px;padding:8px;font-size:12px;max-height:22vh;overflow:auto;white-space:pre-wrap;color:#cfcad8}
    .log:empty{display:none}
    a{color:#ffd23f;font-weight:700}
  </style>
  <div class="p">
    <div class="topo"><b>文 Tradutor de Obras</b><button class="x" title="Fechar">×</button></div>
    <div class="conteudo"></div>
    <div class="log"></div>
  </div>`;
  document.body.append(host);
  const $ = (s) => raiz.querySelector(s);
  const conteudo = $(".conteudo"), caixaLog = $(".log");
  let parado = false, ocupado = false;
  let ultimaLinha = null;
  const log = (txt, substituir = false) => {
    if (substituir && ultimaLinha) ultimaLinha.textContent = txt;
    else { ultimaLinha = document.createElement("div"); ultimaLinha.textContent = txt; caixaLog.append(ultimaLinha); }
    if (!substituir) ultimaLinha = null;
    caixaLog.scrollTop = caixaLog.scrollHeight;
  };
  const logFixo = (txt) => { ultimaLinha = null; log(txt); };
  $(".x").onclick = () => { if (ocupado && !confirm("Parar a importação e fechar?")) return; parado = true; host.remove(); window.__TDO_PAINEL = null; };
  window.__TDO_PAINEL = { mostrar: () => { host.style.display = ""; } };

  if (!TOKEN) { conteudo.innerHTML = `<p class="sub">Botão sem código. Gere o botão de novo no site.</p>`; return; }

  const sync = lerSync();
  const ehCapitulo = sync.page === "chapter" || !!document.querySelector(".rpage-page");
  const ehObra = !!document.querySelector(".mpage__title") || sync.page === "overview";
  if (!ehCapitulo && !ehObra) {
    conteudo.innerHTML = `<p class="sub">Abra a página de uma <b>obra</b> ou de um <b>capítulo</b> no comix.to e toque no botão de novo.</p>`;
    return;
  }

  let obraId = null;
  const linkFinal = () => {
    if (!obraId) return;
    const p = document.createElement("p");
    p.className = "sub";
    p.innerHTML = `Pronto! <a target="_blank" href="${SITE}#/obra/${obraId}">Abrir no Tradutor →</a> (lá toque em “Traduzir pendentes”)`;
    conteudo.append(p);
  };

  async function rodarLista(urls, { seguir = 0, substituir = false } = {}) {
    if (ocupado) return;
    ocupado = true; parado = false;
    conteudo.querySelectorAll("button.acao").forEach((b) => (b.disabled = true));
    const btnParar = document.createElement("button");
    btnParar.className = "b"; btnParar.textContent = "■ Parar";
    btnParar.onclick = () => { parado = true; btnParar.disabled = true; logFixo("Parando depois da página atual…"); };
    conteudo.append(btnParar);
    let ok = 0, erros = 0;
    const fila = [...urls];
    let restantesSeguir = seguir;
    while (fila.length && !parado) {
      const url = fila.shift();
      try {
        const r = await importarCapitulo(url, { substituir, log, parar: () => parado });
        obraId = r.obra_id || obraId;
        ok++;
        if (restantesSeguir > 0 && r.prox) { fila.push(r.prox); restantesSeguir--; }
      } catch (e) {
        erros++; logFixo(`✖ ${e.message}`);
        if (/Botão de importação inválido/.test(e.message)) break;
      }
      if (fila.length && !parado) await esperar(2500);
    }
    logFixo(`Terminado: ${ok} capítulo(s)${erros ? `, ${erros} com erro` : ""}.`);
    btnParar.remove();
    ocupado = false;
    conteudo.querySelectorAll("button.acao").forEach((b) => (b.disabled = false));
    linkFinal();
  }

  async function rodarZip(urls, { seguir = 0 } = {}) {
    if (ocupado) return;
    ocupado = true; parado = false;
    conteudo.querySelectorAll("button.acao").forEach((b) => (b.disabled = true));
    const btnParar = document.createElement("button");
    btnParar.className = "b"; btnParar.textContent = "■ Parar";
    btnParar.onclick = () => { parado = true; btnParar.disabled = true; logFixo("Parando…"); };
    conteudo.append(btnParar);
    try { await C.baixarZip(urls, { seguir, log, parar: () => parado, umPorCapitulo: !!$(".umpor")?.checked }); }
    catch (e) { logFixo("✖ " + e.message); }
    btnParar.remove();
    ocupado = false;
    conteudo.querySelectorAll("button.acao").forEach((b) => (b.disabled = false));
  }

  if (ehObra && !ehCapitulo) {
    const obra = obraDaPagina();
    conteudo.innerHTML = `
      <p class="sub">${obra.titulo ? `<b style="color:#fff">${obra.titulo.replace(/</g, "&lt;")}</b> · ` : ""}${obra.tipo} · ${obra.idioma_origem}</p>
      <div class="linha"><button class="b p1 acao" data-a="obra">Salvar obra no Tradutor</button></div>
      <p class="sub">Capítulos desta lista (troque a página da lista no site e toque em “Atualizar” para ver outros):</p>
      <div class="linha"><button class="b acao" data-a="todos">Marcar todos</button><button class="b acao" data-a="nenhum">Nenhum</button><button class="b acao" data-a="atualizar">Atualizar</button></div>
      <div class="lista"></div>
      <label class="sub"><input type="checkbox" class="subst"> substituir capítulos que já existem</label>
      <div class="linha"><button class="b p1 acao" data-a="importar">Importar marcados</button><button class="b acao" data-a="zip">⬇ Baixar marcados (ZIP)</button></div>
      <label class="sub"><input type="checkbox" class="umpor"> um arquivo por capítulo (CBZ)</label>`;
    const lista = $(".lista");
    let caps = [];
    const desenhar = () => {
      caps = capitulosVisiveis();
      lista.innerHTML = "";
      if (!caps.length) { lista.innerHTML = `<small>Nenhum capítulo visível. Role até a lista de capítulos.</small>`; return; }
      for (const c of caps) {
        const l = document.createElement("label");
        const chk = document.createElement("input");
        chk.type = "checkbox"; chk.checked = c.marcado;
        chk.onchange = () => (c.marcado = chk.checked);
        l.append(chk, `Cap. ${c.numero}`, Object.assign(document.createElement("small"), { textContent: c.grupo ? ` · ${c.grupo}` : "" }));
        lista.append(l);
      }
    };
    desenhar();
    conteudo.onclick = async (ev) => {
      const a = ev.target?.dataset?.a;
      if (!a || ocupado) return;
      if (a === "todos" || a === "nenhum") { caps.forEach((c) => (c.marcado = a === "todos")); lista.querySelectorAll("input").forEach((i) => (i.checked = a === "todos")); }
      if (a === "atualizar") desenhar();
      if (a === "obra") {
        try { const r = await api("importar_obra", { obra }); obraId = r.obra_id; logFixo(r.criada ? "✔ Obra criada no Tradutor." : "✔ Dados da obra atualizados."); linkFinal(); }
        catch (e) { logFixo("✖ " + e.message); }
      }
      if (a === "importar") {
        const escolhidos = caps.filter((c) => c.marcado).sort((x, y) => x.numero - y.numero);
        if (!escolhidos.length) return logFixo("Marque pelo menos um capítulo.");
        try { const r = await api("importar_obra", { obra }); obraId = r.obra_id; }
        catch (e) { return logFixo("✖ " + e.message); }
        rodarLista(escolhidos.map((c) => c.url), { substituir: $(".subst").checked });
      }
      if (a === "zip") {
        const escolhidos = caps.filter((c) => c.marcado).sort((x, y) => x.numero - y.numero);
        if (!escolhidos.length) return logFixo("Marque pelo menos um capítulo.");
        rodarZip(escolhidos.map((c) => c.url));
      }
    };
  } else {
    const numero = sync.number ?? numeroDaUrl(location.href);
    conteudo.innerHTML = `
      <p class="sub"><b style="color:#fff">${String(sync.name || "").replace(/</g, "&lt;")}</b> · Capítulo ${numero}</p>
      <div class="linha"><button class="b p1 acao" data-a="este">Importar este capítulo</button></div>
      <div class="linha"><button class="b acao" data-a="seguir">Este + próximos</button><input type="number" class="qtd" min="1" max="500" value="10"><span class="sub">capítulos</span></div>
      <label class="sub"><input type="checkbox" class="subst"> substituir se já existir</label>
      <div class="linha"><button class="b acao" data-a="zip1">⬇ ZIP deste</button><button class="b acao" data-a="zipn">⬇ ZIP este + próximos</button></div>
      <label class="sub"><input type="checkbox" class="umpor"> um arquivo por capítulo (CBZ)</label>`;
    conteudo.onclick = (ev) => {
      const a = ev.target?.dataset?.a;
      if (!a || ocupado) return;
      const url = location.href.split("#")[0];
      if (a === "este") rodarLista([url], { substituir: $(".subst").checked });
      if (a === "seguir") rodarLista([url], { seguir: Math.max(1, Math.min(500, Number($(".qtd").value) || 1)), substituir: $(".subst").checked });
      if (a === "zip1") rodarZip([url]);
      if (a === "zipn") rodarZip([url], { seguir: Math.max(1, Math.min(500, Number($(".qtd").value) || 1)) });
    };
  }
}

if (window.__TDO_PAINEL) {
  window.__TDO_PAINEL.mostrar();
} else {
  iniciar();
}
