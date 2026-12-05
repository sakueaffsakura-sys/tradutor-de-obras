import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY, BUCKET } from "./config.js";
import { renderizar, canvasParaBlob, refinarBaloes, modoLimpeza, fundosDosBaloes, TIPOS_BALAO, MODOS_LIMPEZA } from "./render.js";
import { chaveRepintura, prepararRepintura, montarRemendo } from "./repintura.js";
import { ALINHAMENTOS, CONTORNOS, CAMPOS_ESTILO, estimarRotacao } from "./texto.js";
import { corteEntre, empilhar, dividirBaloes, precisaVizinhas, montarQuadro, recortarPagina, paraVizinha } from "./costura.js";
import { balaoNoToque, blocosDeTexto, filtrarSemTraducao, textosSemTraducao, recorteEmVolta } from "./detector.js";
import { opcoesFontes, fonteDoBalao, carregarFonte } from "./fontes.js";
import { analisarArquivos, prepararImagem, obraDoHtml, normalizarObraComix, decodificar, bookmarklet } from "./importar.js";
import "./comix-core.js"; // Zip e salvarArquivo (globalThis.TDOCore)

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById("app");
let usuario = null;
let config = { modelo: "gpt-4o", idioma_destino: "Português (Brasil)" };

const TIPOS = { manhwa: "Manhwa", manga: "Mangá", manhua: "Manhua", comic: "Comic", outro: "Outro" };
const ORIGENS = ["auto", "Coreano", "Japonês", "Chinês", "Inglês", "Espanhol", "Indonésio", "Francês"];
const DESTINOS = ["Português (Brasil)", "Português (Portugal)", "Inglês", "Espanhol"];
const STATUS = { pendente: "Pendente", traduzindo: "Traduzindo…", traduzida: "Traduzida", salva: "Salva", revisada: "Revisada ✔", atencao: "Revisar ⚠", erro: "Erro" };
const PRONTAS = ["salva", "revisada", "atencao"];

// ---------- utilidades ----------
function h(tag, attrs = {}, ...filhos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const f of filhos.flat()) {
    if (f === null || f === undefined || f === false) continue;
    el.append(f instanceof Node ? f : document.createTextNode(String(f)));
  }
  return el;
}
const $ = (s, r = document) => r.querySelector(s);

let toastTimer;
function aviso(msg, tipo = "") {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast " + tipo;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), tipo === "erro" ? 6000 : 3000);
}

// ---------- tarefas longas (traduzir/revisar em lote) ----------
// Mantém a tela do celular acesa (se a tela apagar, o navegador pausa o site e a tradução para),
// avisa antes de fechar a aba e mostra o andamento em qualquer tela, com botão para parar.
let tarefaAtual = null;
async function rodarTarefa(titulo, fn) {
  if (tarefaAtual) { aviso(`Espere terminar: ${tarefaAtual.titulo}.`, "erro"); return null; }
  const t = { titulo, parar: false };
  tarefaAtual = t;
  const texto = $("#tarefaTexto"), btn = $("#tarefaParar");
  t.mostrar = (msg) => { t.msg = msg; texto.textContent = `${titulo}: ${msg}`; };
  t.mostrar("começando…");
  btn.disabled = false; btn.textContent = "⏹ Parar";
  btn.onclick = () => { t.parar = true; filaPausada = true; btn.disabled = true; btn.textContent = "Parando…"; t.mostrar("parando depois das páginas em andamento…"); };
  atualizarPilula();
  let trava = null;
  const pegarTrava = async () => {
    try { if ("wakeLock" in navigator && document.visibilityState === "visible" && !trava) { trava = await navigator.wakeLock.request("screen"); trava.addEventListener?.("release", () => (trava = null)); } } catch { trava = null; }
  };
  const aoVoltar = () => { if (document.visibilityState === "visible") pegarTrava(); };
  const naoSair = (e) => { e.preventDefault(); e.returnValue = ""; return ""; };
  document.addEventListener("visibilitychange", aoVoltar);
  window.addEventListener("beforeunload", naoSair);
  await pegarTrava();
  try { return await fn(t); }
  finally {
    document.removeEventListener("visibilitychange", aoVoltar);
    window.removeEventListener("beforeunload", naoSair);
    try { await trava?.release(); } catch { /* já solta */ }
    tarefaAtual = null;
    atualizarPilula();
  }
}

// ---------- fila de capítulos ----------
// Cada capítulo pedido entra na fila e espera o anterior terminar. A fila fica guardada no aparelho:
// se o site fechar, ela aparece parada na volta, com "Continuar".
const FILA_CHAVE = "tdo_fila";
let fila = [];
try { fila = JSON.parse(localStorage.getItem(FILA_CHAVE) || "[]").filter((x) => x && x.capId); } catch { fila = []; }
let filaRodando = false, filaPausada = fila.length > 0;
const salvarFila = () => { try { localStorage.setItem(FILA_CHAVE, JSON.stringify(fila)); } catch { /* sem espaço */ } };
const NOME_ACAO = { traduzir: "Traduzir", revisar: "Revisar" };

function adicionarFila(item) {
  const igual = fila.findIndex((x) => x.capId === item.capId && x.tipo === item.tipo);
  if (igual >= 0) { aviso(`Esse capítulo já está na fila (posição ${igual + 1}).`); return; }
  fila.push({ ...item, uid: usuario?.id, id: Math.random().toString(36).slice(2, 9), quando: Date.now() });
  salvarFila();
  const pos = fila.length;
  if (filaRodando || tarefaAtual) aviso(`Na fila: posição ${pos}. Começa quando terminar o que está sendo feito.`);
  if (!tarefaAtual) filaPausada = false;
  atualizarPilula();
  processarFila();
}

async function processarFila() {
  if (filaRodando || filaPausada || !usuario) return;
  filaRodando = true;
  try {
    while (fila.length && !filaPausada) {
      const item = fila[0];
      let r = null;
      try { r = await rodarTarefa(item.titulo, (tarefa) => executarItemFila(item, tarefa)); }
      catch (e) { r = { erro: e.message }; aviso(`${item.titulo}: ${e.message}`, "erro"); }
      if (r?.parou) { // fica na frente: "Continuar" retoma de onde parou
        filaPausada = true;
        aviso(`Parado (${r.feitas || 0} página(s) feitas). A fila ficou guardada: toque em ▶ Continuar para seguir.`);
        break;
      }
      fila = fila.filter((x) => x.id !== item.id); salvarFila();
      if (r?.parado) { filaPausada = true; aviso(r.parado, "erro"); break; }
      avisarFila({ capId: item.capId, fim: true });
    }
    if (!fila.length && !filaPausada) aviso(`Fila concluída! ✔${ultimoResumo.texto ? ` ${ultimoResumo.texto}` : ""}`, ultimoResumo.erro ? "erro" : "");
  } finally { filaRodando = false; atualizarPilula(); }
}

let ultimoResumo = {}; // resumo do último capítulo feito pela fila (vai junto no "Fila concluída")
const avisarFila = (detalhe) => window.dispatchEvent(new CustomEvent("tdo-fila", { detail: detalhe }));

async function executarItemFila(item, tarefa) {
  const cap = checar(await sb.from("tr_capitulos").select("*, obras:tr_obras(*)").eq("id", item.capId).maybeSingle());
  if (!cap) return { feitas: 0, erros: 0 }; // capítulo apagado: só sai da fila
  const obra = cap.obras;
  const paginas = checar(await sb.from("tr_paginas").select("*").eq("capitulo_id", cap.id).order("ordem"));
  const prog = (f, t, e, rot) => {
    const msg = `${rot} ${f}/${t} páginas${e ? ` · ${e} com erro` : ""}`;
    tarefa.mostrar(msg);
    avisarFila({ capId: cap.id, f, t, e, msg });
  };
  let r, lista;
  if (item.tipo === "revisar") {
    lista = paginas.filter((p) => ["salva", "atencao", "traduzida"].includes(p.status) || (item.incluirRevisadas && p.status === "revisada"));
    r = await revisarLote(lista, obra, item.modelo, (f, t, e) => prog(f, t, e, "revisando"), { tarefa });
  } else {
    lista = paginas.filter((p) => (item.refazer ? !p.manual || item.incluirManuais : !PRONTAS.includes(p.status)));
    r = lista.length ? await traduzirLote(lista, obra, item.modelo, (f, t, e) => prog(f, t, e, "traduzindo"), { revisar: item.revisar, refazer: item.refazer, corrigir: item.corrigir !== false, tarefa }) : { feitas: 0, erros: 0 };
  }
  // resumo do capítulo: quantas ficaram certas, quantas pedem uma olhada, quantas faltaram
  if (lista.length && !r.parou) {
    const st = checar(await sb.from("tr_paginas").select("status").eq("capitulo_id", cap.id)).map((p) => p.status);
    const certas = st.filter((x) => x === "salva" || x === "revisada").length, olhar = st.filter((x) => x === "atencao").length, faltam = st.length - certas - olhar;
    ultimoResumo = { texto: `Cap. ${Number(cap.numero)}: ${certas} página(s) certa(s)${olhar ? `, ${olhar} com ⚠ para conferir` : ""}${faltam ? `, ${faltam} sem tradução` : ""}.`, erro: !!(olhar || faltam) };
    aviso(ultimoResumo.texto, ultimoResumo.erro ? "erro" : "");
  }
  // terminou o capítulo inteiro: manda só o capítulo para a obra que já está no Better Mangá
  if (item.enviarBM && !r.parou && !r.parado && obra.bettermanga_serie) {
    const agora = checar(await sb.from("tr_paginas").select("status").eq("capitulo_id", cap.id));
    if (agora.length && agora.every((p) => PRONTAS.includes(p.status))) {
      tarefa.mostrar("enviando ao Better Mangá…");
      try {
        const e = await chamar("bettermanga_enviar_capitulo", { capitulo_id: cap.id, publicar: item.publicar !== false, substituir: true });
        if (e.ok === false) aviso(`Cap. ${Number(cap.numero)}: não enviado, faltam páginas.`, "erro");
        else aviso(`Cap. ${Number(cap.numero)} enviado ao Better Mangá ✔`);
      } catch (e) { aviso(`Better Mangá (cap. ${Number(cap.numero)}): ${e.message}`, "erro"); }
    } else aviso(`Cap. ${Number(cap.numero)} não foi enviado ao Better Mangá: tem página sem tradução.`, "erro");
  }
  return r;
}

function atualizarPilula() {
  const caixa = $("#tarefa");
  if (!caixa) return;
  const espera = fila.length - (tarefaAtual ? 1 : 0);
  caixa.hidden = !tarefaAtual && !fila.length;
  $("#tarefaGiro").hidden = !tarefaAtual;
  $("#tarefaQtd").textContent = fila.length ? String(fila.length) : "";
  $("#tarefaFila").hidden = !fila.length;
  const parar = $("#tarefaParar");
  if (!tarefaAtual && fila.length) {
    $("#tarefaTexto").textContent = `Fila parada: ${fila.length} capítulo(s)`;
    parar.disabled = false; parar.textContent = "▶ Continuar";
    parar.onclick = () => { filaPausada = false; processarFila(); };
  } else if (tarefaAtual && espera > 0) {
    $("#tarefaTexto").textContent = `${tarefaAtual.titulo}: ${tarefaAtual.msg || "…"} · +${espera} na fila`;
  }
  if (!$("#filaPainel").hidden) desenharPainelFila();
}

function desenharPainelFila() {
  const painel = $("#filaPainel");
  painel.replaceChildren(h("div", { class: "fila-caixa cartao" },
    h("div", { class: "linha entre" }, h("b", {}, `Fila (${fila.length})`), h("button", { class: "link", onclick: () => (painel.hidden = true) }, "fechar")),
    fila.length ? h("ol", { class: "fila-lista" }, fila.map((x, k) => {
      const rodando = k === 0 && tarefaAtual;
      const tirar = h("button", { class: "link perigo", type: "button" }, "tirar");
      tirar.onclick = () => { fila = fila.filter((y) => y.id !== x.id); salvarFila(); atualizarPilula(); };
      const subir = h("button", { class: "link", type: "button", title: "Passar para a frente" }, "↑");
      subir.onclick = () => { const i = fila.indexOf(x); if (i > (tarefaAtual ? 1 : 0)) { [fila[i - 1], fila[i]] = [fila[i], fila[i - 1]]; salvarFila(); atualizarPilula(); } };
      return h("li", {}, h("span", {}, `${NOME_ACAO[x.tipo] || x.tipo}: `, h("a", { href: `#/capitulo/${x.capId}` }, x.titulo),
        rodando ? h("small", { class: "rodando" }, " — agora") : "", x.enviarBM ? h("small", {}, " · envia ao Better Mangá") : ""),
        rodando ? "" : h("span", { class: "acoes-fila" }, k > (tarefaAtual ? 1 : 0) ? subir : "", tirar));
    })) : h("p", { class: "sub" }, "A fila está vazia."),
    fila.length && !tarefaAtual ? h("div", { class: "linha" },
      h("button", { class: "btn primario", onclick: () => { painel.hidden = true; filaPausada = false; processarFila(); } }, "▶ Continuar a fila"),
      h("button", { class: "btn perigo", onclick: () => { if (confirm("Esvaziar a fila?")) { fila = []; salvarFila(); atualizarPilula(); painel.hidden = true; } } }, "Esvaziar")) : null));
}
document.addEventListener("click", (ev) => {
  if (ev.target.closest?.("#tarefaFila")) { const p = $("#filaPainel"); p.hidden = !p.hidden; if (!p.hidden) desenharPainelFila(); }
  else if (ev.target.id === "filaPainel") ev.target.hidden = true;
});

// Página que ficou "Traduzindo…" porque a tradução foi interrompida (tela apagou, aba fechou).
const interrompida = (p) => p.status === "traduzindo" && Date.now() - Date.parse(p.updated_at || 0) > 8 * 60 * 1000;
const rotuloStatus = (p) => (interrompida(p) ? "Interrompida" : STATUS[p.status] || p.status);

function tela(...filhos) {
  app.replaceChildren(...filhos);
  window.scrollTo(0, 0);
}

async function chamar(acao, dados = {}) {
  const { data: { session } } = await sb.auth.getSession();
  const headers = { "Content-Type": "application/json", apikey: SUPABASE_KEY };
  if (session) headers.Authorization = `Bearer ${session.access_token}`;
  const r = await fetch(`${SUPABASE_URL}/functions/v1/tradutor`, {
    method: "POST", headers, body: JSON.stringify({ acao, ...dados }),
  });
  let j = {};
  try { j = await r.json(); } catch { /* vazio */ }
  if (!r.ok || j.erro) throw new Error(j.erro || j.message || `Erro ${r.status}`);
  return j;
}

// Tradução e revisão usam o raciocínio máximo do modelo; se passar do tempo do servidor, repete com esforço médio.
async function chamarIA(acao, dados) {
  try { return await chamar(acao, dados); }
  catch (e) {
    if (!/Erro 5\d\d|WORKER|timed? ?out|tempo limite|Failed to fetch|NetworkError|Load failed/i.test(e.message)) throw e;
    return await chamar(acao, { ...dados, esforco: "medium" });
  }
}

function checar({ data, error }) {
  if (error) throw error;
  return data;
}

const cacheUrl = new Map();
async function urlAssinada(path) {
  if (!path) return null;
  const c = cacheUrl.get(path);
  if (c && c.exp > Date.now()) return c.url;
  const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
  if (!data) return null;
  cacheUrl.set(path, { url: data.signedUrl, exp: Date.now() + 50 * 60 * 1000 });
  return data.signedUrl;
}

async function carregarImagem(path) {
  const { data, error } = await sb.storage.from(BUCKET).download(path);
  if (error) throw error;
  const url = URL.createObjectURL(data);
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

// Remendos redesenhados pela IA de imagem (ficam guardados; carregados uma vez por sessão)
const cacheRemendo = new Map();
function carregarRemendo(path) {
  if (!cacheRemendo.has(path)) {
    const p = carregarImagem(path);
    p.catch(() => cacheRemendo.delete(path));
    cacheRemendo.set(path, p);
  }
  return cacheRemendo.get(path);
}
const opcoesRender = (obra, maiusculas) => ({ maiusculas: !!maiusculas, fontePadrao: obra?.fonte, carregarRemendo });

// Preferência: redesenhar com a IA de imagem o texto que está sobre o desenho (padrão: ligado)
const repintarLigado = () => localStorage.getItem("tdo_repintar") !== "0";
function opcaoRepintar() {
  const c = h("input", { type: "checkbox", checked: repintarLigado() });
  c.onchange = () => localStorage.setItem("tdo_repintar", c.checked ? "1" : "0");
  return h("label", { class: "inline check", title: "Onde o texto está em cima do desenho (efeitos sonoros, texto fora do balão), a IA de imagem da sua conta redesenha a arte embaixo, na qualidade máxima. Leva mais tempo." }, c, "redesenhar a arte com a IA de imagem");
}

function imgAssinada(path, attrs = {}) {
  const img = h("img", { loading: "lazy", alt: "", ...attrs });
  if (path) urlAssinada(path).then((u) => u && (img.src = u));
  return img;
}

function capaObra(o, grande = false) {
  const letra = () => h("span", {}, (o.titulo || "?").slice(0, 1).toUpperCase());
  if (o.capa_path) return imgAssinada(o.capa_path);
  if (o.capa_url) {
    const img = h("img", { src: o.capa_url, referrerpolicy: "no-referrer", loading: "lazy", alt: "" });
    img.onerror = () => img.replaceWith(letra());
    return img;
  }
  return letra();
}

const extensao = (nome) => (nome.match(/\.([a-z0-9]+)$/i)?.[1] || "jpg").toLowerCase();
const ordenarArquivos = (lista) => [...lista].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

function botaoCarregando(btn, texto) {
  const antes = [...btn.childNodes];
  btn.disabled = true;
  btn.textContent = texto;
  return () => { btn.disabled = false; btn.replaceChildren(...antes); };
}

async function carregarConfig() {
  const { data } = await sb.from("tr_configuracoes").select("*").eq("user_id", usuario.id).maybeSingle();
  if (data) config = data;
  chamar("status").then((s) => $("#pontoConexao").classList.toggle("on", !!s.conectado)).catch(() => {});
}

// ---------- login ----------
function telaLogin() {
  $("#topo").hidden = true;
  const email = h("input", { type: "email", placeholder: "seu@email.com", required: true, autocomplete: "email" });
  const senha = h("input", { type: "password", placeholder: "Senha (mín. 6)", required: true, minlength: 6, autocomplete: "current-password" });
  const btnEntrar = h("button", { class: "btn primario", type: "submit" }, "Entrar");
  const btnCriar = h("button", { class: "btn", type: "button" }, "Criar conta");

  btnCriar.onclick = async () => {
    if (!email.value || senha.value.length < 6) return aviso("Preencha e-mail e senha (mín. 6).", "erro");
    const fim = botaoCarregando(btnCriar, "Criando…");
    try {
      await chamar("cadastrar", { email: email.value, senha: senha.value });
      const { error } = await sb.auth.signInWithPassword({ email: email.value, password: senha.value });
      if (error) throw error;
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  const form = h("form", {
    class: "cartao login",
    onsubmit: async (ev) => {
      ev.preventDefault();
      const fim = botaoCarregando(btnEntrar, "Entrando…");
      const { error } = await sb.auth.signInWithPassword({ email: email.value, password: senha.value });
      if (error) aviso(error.message === "Invalid login credentials" ? "E-mail ou senha incorretos." : error.message, "erro");
      fim();
    },
  },
    h("div", { class: "login-marca" }, h("span", { class: "marca-balao grande" }, "文"), h("h1", {}, "Tradutor ", h("em", {}, "de Obras"))),
    h("p", { class: "sub" }, "Traduza mangá, manhwa, manhua e comics com o modelo de IA que você escolher."),
    h("label", {}, "E-mail", email),
    h("label", {}, "Senha", senha),
    h("div", { class: "linha" }, btnEntrar, btnCriar),
  );
  tela(h("section", { class: "centro" }, form));
}

// ---------- obras ----------
// Seletor de fonte: fontes guardadas no repositório + qualquer fonte do Google Fonts.
function seletorFonte(atual = "", rotuloVazio = "Automática") {
  const opcoes = opcoesFontes();
  const conhecida = !atual || opcoes.some((o) => o.nome === atual);
  const sel = h("select", {},
    h("option", { value: "" }, rotuloVazio),
    opcoes.map((o) => h("option", { value: o.nome, selected: o.nome === atual }, o.rotulo)),
    h("option", { value: "__google", selected: !conhecida }, "Outra do Google Fonts…"));
  const outra = h("input", { placeholder: "Nome no Google Fonts (ex.: Roboto Condensed)", value: conhecida ? "" : atual.replace(/^Google:\s*/i, ""), hidden: conhecida });
  sel.onchange = () => { outra.hidden = sel.value !== "__google"; };
  const caixa = h("div", { class: "seletor-fonte" }, sel, outra);
  caixa.valor = () => (sel.value === "__google" ? (outra.value.trim() ? `Google: ${outra.value.trim()}` : "") : sel.value);
  caixa.aoMudar = (fn) => { sel.addEventListener("change", fn); outra.addEventListener("change", fn); };
  return caixa;
}

function formObra(obra = null, aoSalvar) {
  const f = {
    titulo: h("input", { required: true, value: obra?.titulo || "", placeholder: "Ex.: Solo Leveling" }),
    tipo: h("select", {}, Object.entries(TIPOS).map(([v, t]) => h("option", { value: v, selected: obra?.tipo === v }, t))),
    origem: h("select", {}, ORIGENS.map((o) => h("option", { value: o, selected: (obra?.idioma_origem || "auto") === o }, o === "auto" ? "Detectar automaticamente" : o))),
    destino: h("select", {}, DESTINOS.map((o) => h("option", { value: o, selected: (obra?.idioma_destino || config.idioma_destino) === o }, o))),
    descricao: h("textarea", { rows: 3, placeholder: "Sinopse (opcional)" }, obra?.descricao || ""),
    glossario: h("textarea", { rows: 4, placeholder: "Um por linha. Ex.:\n성진우 = Sung Jinwoo\n헌터 = Caçador" }, obra?.glossario || ""),
    capa: h("input", { type: "file", accept: "image/*" }),
    fonte: seletorFonte(obra?.fonte || "", "Automática (por tipo de balão)"),
    placas: h("input", { type: "checkbox", checked: obra ? obra.traduzir_placas !== false : true }),
    sfx: h("input", { type: "checkbox", checked: obra ? obra.traduzir_sfx === true : false }),
    glosAuto: h("input", { type: "checkbox", checked: obra ? obra.glossario_auto !== false : true }),
  };
  const btn = h("button", { class: "btn primario", type: "submit" }, obra ? "Salvar alterações" : "Criar obra");
  const form = h("form", {
    class: "cartao form",
    onsubmit: async (ev) => {
      ev.preventDefault();
      const fim = botaoCarregando(btn, "Salvando…");
      try {
        const dados = {
          titulo: f.titulo.value.trim(), tipo: f.tipo.value, idioma_origem: f.origem.value,
          idioma_destino: f.destino.value, descricao: f.descricao.value.trim() || null, glossario: f.glossario.value.trim() || null,
          fonte: f.fonte.valor() || null,
          traduzir_placas: f.placas.checked, traduzir_sfx: f.sfx.checked, glossario_auto: f.glosAuto.checked,
        };
        let salvo = obra
          ? checar(await sb.from("tr_obras").update(dados).eq("id", obra.id).select().single())
          : checar(await sb.from("tr_obras").insert(dados).select().single());
        const arq = f.capa.files[0];
        if (arq) {
          const path = `${usuario.id}/${salvo.id}/capa.${extensao(arq.name)}`;
          checar(await sb.storage.from(BUCKET).upload(path, arq, { upsert: true, contentType: arq.type }));
          cacheUrl.delete(path);
          salvo = checar(await sb.from("tr_obras").update({ capa_path: path }).eq("id", salvo.id).select().single());
        }
        aviso(obra ? "Obra atualizada." : "Obra criada!");
        aoSalvar(salvo);
      } catch (e) { aviso(e.message, "erro"); }
      fim();
    },
  },
    h("h2", {}, obra ? "Editar obra" : "Nova obra"),
    h("label", {}, "Título *", f.titulo),
    h("div", { class: "grade2" },
      h("label", {}, "Tipo", f.tipo),
      h("label", {}, "Idioma original", f.origem),
    ),
    h("label", {}, "Traduzir para", f.destino),
    h("label", {}, "Descrição", f.descricao),
    h("fieldset", { class: "o-que-traduzir" },
      h("legend", {}, "O que traduzir"),
      h("small", {}, "A IA analisa cada texto e só traduz o que o leitor precisa. Marca d'água, créditos, enfeites, nomes e texto que já está em português nunca são traduzidos."),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: true, disabled: true }), "Falas, pensamentos, narração e mensagens (sempre)"),
      h("label", { class: "check" }, f.placas, "Placas, telas e avisos — só os que importam para a história"),
      h("label", { class: "check" }, f.sfx, "Efeitos sonoros (BAM, ARGH…) — redesenha a arte embaixo, demora mais")),
    h("label", {}, "Glossário de nomes e termos", h("small", {}, "A IA vai usar sempre estes termos — deixa a tradução consistente."), f.glossario),
    h("label", { class: "check" }, f.glosAuto, "Aprender nomes e termos sozinho (a IA vai completando o glossário a cada página)"),
    h("label", {}, "Fonte da tradução", h("small", {}, "As fontes ficam guardadas no site; outras podem vir do Google Fonts (ex.: Google: Roboto)."), f.fonte),
    h("label", {}, "Capa", f.capa),
    btn,
  );
  return form;
}

async function telaObras() {
  tela(h("div", { class: "carregando" }, "Carregando obras…"));
  const obras = checar(await sb.from("tr_obras").select("*, capitulos:tr_capitulos(count)").order("created_at", { ascending: false }));
  const area = h("div", {});
  const btnNova = h("button", { class: "btn primario" }, "+ Nova obra");
  btnNova.onclick = () => {
    area.replaceChildren(formObra(null, (o) => (location.hash = `#/obra/${o.id}`)));
    area.scrollIntoView({ behavior: "smooth" });
  };

  const grade = obras.length
    ? h("div", { class: "grade-obras" }, obras.map((o) =>
        h("a", { class: "obra", href: `#/obra/${o.id}` },
          h("div", { class: "capa" }, capaObra(o), h("span", { class: "selo" }, TIPOS[o.tipo] || o.tipo)),
          h("strong", {}, o.titulo),
          h("small", {}, `${o.capitulos?.[0]?.count || 0} capítulo(s) · ${o.idioma_destino}`),
        )))
    : h("div", { class: "vazio cartao" },
        h("p", { class: "balao-vazio" }, "Nenhuma obra ainda!"),
        h("p", {}, "Primeiro crie a obra; depois adicione capítulos com as páginas para traduzir."));

  tela(
    h("div", { class: "cabecalho" }, h("h1", {}, "Minhas obras"), h("div", { class: "linha" }, h("a", { class: "btn", href: "#/importar" }, "⬇ Puxar do comix.to"), btnNova)),
    grade,
    area,
  );
  if (!obras.length) btnNova.click();
}

async function apagarArquivos(paths) {
  const lista = [...new Set(paths.filter(Boolean))];
  for (let i = 0; i < lista.length; i += 100) await sb.storage.from(BUCKET).remove(lista.slice(i, i + 100));
}
// Todos os arquivos de uma pasta do armazenamento (com subpastas). Devolve [{ path, tamanho }].
async function listarPasta(prefixo) {
  const saida = [];
  const pastas = [prefixo.replace(/\/$/, "")];
  while (pastas.length) {
    const pasta = pastas.shift();
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await sb.storage.from(BUCKET).list(pasta, { limit: 1000, offset });
      if (error) throw error;
      for (const it of data || []) {
        const path = `${pasta}/${it.name}`;
        if (it.id == null && !it.metadata) pastas.push(path);
        else saida.push({ path, tamanho: Number(it.metadata?.size) || 0, quando: Date.parse(it.updated_at || it.created_at || "") || 0 });
      }
      if (!data || data.length < 1000) break;
    }
  }
  return saida;
}
// Apaga a pasta inteira (originais, traduzidas, remendos e versões antigas que ficaram para trás).
async function apagarPasta(prefixo) {
  const arquivos = await listarPasta(prefixo);
  await apagarArquivos(arquivos.map((a) => a.path));
  arquivos.forEach((a) => { cacheUrl.delete(a.path); cacheRemendo.delete(a.path); });
  return arquivos.length;
}

async function telaObra(id, enviar = null) {
  tela(h("div", { class: "carregando" }, "Carregando…"));
  const obra = checar(await sb.from("tr_obras").select("*").eq("id", id).single());
  const caps = checar(await sb.from("tr_capitulos").select("*, paginas:tr_paginas(status)").eq("obra_id", id).order("numero", { ascending: false }));
  const area = h("div", {});

  const btnEditar = h("button", { class: "btn" }, "Editar");
  btnEditar.onclick = () => area.replaceChildren(formObra(obra, () => telaObra(id)));
  const btnApagar = h("button", { class: "btn perigo" }, "Apagar obra");
  btnApagar.onclick = async () => {
    if (!confirm(`Apagar "${obra.titulo}" com todos os capítulos e imagens? Não dá para desfazer.${obra.bettermanga_serie ? "\n\nO que já foi enviado ao Better Mangá continua lá." : ""}`)) return;
    const fim = botaoCarregando(btnApagar, "Apagando…");
    try {
      checar(await sb.from("tr_obras").delete().eq("id", id));
      await apagarPasta(`${usuario.id}/${id}`).catch(() => {});
      aviso("Obra apagada.");
      location.hash = "#/obras";
    } catch (e) { aviso(e.message, "erro"); fim(); }
  };

  const proximo = caps.length ? Math.floor(Math.max(...caps.map((c) => Number(c.numero)))) + 1 : 1;
  const btnCap = h("button", { class: "btn primario" }, "+ Novo capítulo");
  btnCap.onclick = () => { area.replaceChildren(formCapitulo(obra, proximo)); area.scrollIntoView({ behavior: "smooth" }); };
  const btnImportar = h("button", { class: "btn primario" }, "📦 Importar CBZ/ZIP");
  btnImportar.onclick = () => { area.replaceChildren(importadorCapitulos(obra, caps)); area.scrollIntoView({ behavior: "smooth" }); };
  const pendentes = caps.reduce((n, c) => n + c.paginas.filter((p) => !PRONTAS.includes(p.status)).length, 0);
  const btnTraduzirTudo = h("button", { class: "btn" }, `✨ Traduzir pendentes (${pendentes} pág.)`);
  btnTraduzirTudo.disabled = !pendentes;
  btnTraduzirTudo.onclick = () => { area.replaceChildren(painelTraduzirObra(obra)); area.scrollIntoView({ behavior: "smooth" }); };
  const paraRevisar = caps.reduce((n, c) => n + c.paginas.filter((p) => ["salva", "atencao"].includes(p.status)).length, 0);
  const comAtencao = caps.reduce((n, c) => n + c.paginas.filter((p) => p.status === "atencao").length, 0);
  const btnRevisarObra = h("button", { class: "btn" }, `🔍 Revisar obra${paraRevisar ? ` (${paraRevisar} pág.)` : ""}`);
  btnRevisarObra.onclick = () => { area.replaceChildren(painelTraduzirObra(obra, "revisar")); area.scrollIntoView({ behavior: "smooth" }); };
  const abrirEnvio = (capInicial = null) => { area.replaceChildren(painelBetterManga(obra, caps, capInicial)); area.scrollIntoView({ behavior: "smooth" }); };
  const btnBM = h("button", { class: "btn primario" }, "🚀 Enviar ao Better Mangá");
  btnBM.disabled = !caps.length;
  btnBM.onclick = () => abrirEnvio();
  const btnJson = h("button", { class: "btn" }, "{ } JSON dos links");
  btnJson.disabled = !caps.length;
  btnJson.onclick = () => { area.replaceChildren(painelJsonObra(obra, caps)); area.scrollIntoView({ behavior: "smooth" }); };

  // situação no Better Mangá (só se a obra já foi enviada)
  const linhaBM = h("p", { class: "linha-bm", hidden: !obra.bettermanga_slug });
  if (obra.bettermanga_slug) {
    const link = (texto) => h("a", { href: linkObraBM(obra.bettermanga_slug), target: "_blank", rel: "noopener" }, texto);
    linhaBM.append("Better Mangá: ", link("ver obra ↗"));
    chamar("bettermanga_obra", { obra_id: obra.id }).then((r) => {
      if (!r.serie) { linhaBM.hidden = true; return; }
      linhaBM.replaceChildren("Better Mangá: ", h("a", { href: linkObraBM(r.serie.slug), target: "_blank", rel: "noopener" }, `${r.serie.titulo} ↗`),
        ` · ${r.serie.publicada ? "publicada" : "rascunho"} · ${r.numeros.length} cap. no site`);
    }).catch(() => {});
  }

  tela(
    h("p", { class: "trilha" }, h("a", { href: "#/obras" }, "Obras"), " › ", obra.titulo),
    h("section", { class: "obra-topo cartao" },
      h("div", { class: "capa grande" }, capaObra(obra)),
      h("div", { class: "obra-info" },
        h("h1", {}, obra.titulo),
        h("p", { class: "tags" }, h("span", {}, TIPOS[obra.tipo]), h("span", {}, obra.idioma_origem === "auto" ? "Origem: automática" : obra.idioma_origem), h("span", {}, "→ " + obra.idioma_destino)),
        obra.descricao && h("p", { class: "desc-obra", title: "Toque para ver tudo", onclick: (e) => e.currentTarget.classList.toggle("aberta") }, obra.descricao),
        obra.glossario && h("details", {}, h("summary", {}, "Glossário"), h("pre", {}, obra.glossario)),
        obra.fonte_url && h("p", {}, h("a", { href: obra.fonte_url, target: "_blank", rel: "noopener" }, "Página original ↗")),
        comAtencao ? h("p", { class: "alerta" }, `⚠ ${comAtencao} página(s) marcadas para você conferir.`) : null,
        linhaBM,
        h("div", { class: "linha" }, btnImportar, btnCap, btnTraduzirTudo, btnRevisarObra, btnEditar, btnApagar),
        h("div", { class: "linha" }, btnBM, btnJson),
      ),
    ),
    h("h2", {}, "Capítulos"),
    caps.length
      ? h("div", { class: "lista-caps" }, caps.map((c) => {
          const total = c.paginas.length;
          const prontas = c.paginas.filter((p) => PRONTAS.includes(p.status)).length;
          const atencao = c.paginas.filter((p) => p.status === "atencao").length;
          return h("a", { class: "cap cartao", href: `#/capitulo/${c.id}` },
            h("strong", {}, `Capítulo ${Number(c.numero)}`, c.titulo ? ` — ${c.titulo}` : ""),
            h("span", { class: "barra" }, h("i", { style: `width:${total ? (prontas / total) * 100 : 0}%` })),
            h("small", {}, `${prontas}/${total} páginas traduzidas${atencao ? ` · ⚠ ${atencao} para conferir` : ""}`),
            c.bettermanga_em ? h("span", { class: "selo-site" }, "no Better Mangá") : null);
        }))
      : h("p", { class: "vazio" }, "Nenhum capítulo. Use “📦 Importar CBZ/ZIP” ou “+ Novo capítulo”."),
    area,
  );
  if (enviar) {
    history.replaceState(null, "", `#/obra/${id}`);
    abrirEnvio(typeof enviar === "string" ? enviar : null);
  }
}

async function enviarPaginas(obra, capId, arquivos, ordemInicial, progresso) {
  const lista = ordenarArquivos(arquivos);
  const linhas = [];
  for (let i = 0; i < lista.length; i++) {
    const arq = lista[i];
    const ordem = ordemInicial + i;
    const path = `${usuario.id}/${obra.id}/${capId}/${String(ordem).padStart(3, "0")}-${Date.now().toString(36)}.${extensao(arq.name)}`;
    checar(await sb.storage.from(BUCKET).upload(path, arq, { contentType: arq.type || "image/jpeg" }));
    linhas.push({ capitulo_id: capId, ordem, original_path: path });
    progresso?.(i + 1, lista.length);
  }
  if (linhas.length) checar(await sb.from("tr_paginas").insert(linhas));
}

function formCapitulo(obra, numero) {
  const num = h("input", { type: "number", step: "0.1", value: numero, required: true });
  const titulo = h("input", { placeholder: "Opcional" });
  const arquivos = h("input", { type: "file", accept: "image/*", multiple: true, required: true });
  const info = h("small", {}, "Selecione todas as páginas de uma vez (são ordenadas pelo nome do arquivo).");
  const btn = h("button", { class: "btn primario", type: "submit" }, "Criar capítulo e enviar páginas");
  return h("form", {
    class: "cartao form",
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (!arquivos.files.length) return aviso("Escolha as páginas.", "erro");
      btn.disabled = true;
      try {
        const cap = checar(await sb.from("tr_capitulos").insert({ obra_id: obra.id, numero: Number(num.value), titulo: titulo.value.trim() || null }).select().single());
        await enviarPaginas(obra, cap.id, arquivos.files, 1, (a, t) => (btn.textContent = `Enviando ${a}/${t}…`));
        aviso("Capítulo criado!");
        location.hash = `#/capitulo/${cap.id}`;
      } catch (e) {
        aviso(e.message.includes("duplicate") ? "Já existe um capítulo com esse número." : e.message, "erro");
        btn.disabled = false; btn.textContent = "Criar capítulo e enviar páginas";
      }
    },
  },
    h("h2", {}, "Novo capítulo"),
    h("div", { class: "grade2" }, h("label", {}, "Número", num), h("label", {}, "Título", titulo)),
    h("label", {}, "Páginas", arquivos, info),
    btn,
  );
}

// ---------- capítulo ----------
function seletorModelo(atual) {
  const sel = h("select", { class: "modelo" }, h("option", { value: atual }, atual));
  chamar("listar_modelos").then(({ modelos }) => {
    if (!modelos.length) return;
    const escolhido = modelos.includes(atual) ? atual : modelos[0];
    sel.replaceChildren(...modelos.map((m) => h("option", { value: m, selected: m === escolhido }, m)));
  }).catch(() => {});
  return sel;
}

// Pede a tradução à IA. Página longa (webtoon) vai em trechos que se sobrepõem — inteira, a imagem seria
// encolhida e as letras ficariam pequenas demais para a IA ler e posicionar direito.
const PROPORCAO_LONGA = 2.3;
async function traduzirComIA(pagina, obra, modelo, img, aoPasso, { gravar = true, sempreTrechos = false } = {}) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  let r;
  if (H / W <= PROPORCAO_LONGA && !sempreTrechos) r = await chamarIA("traduzir", { pagina_id: pagina.id, modelo, ...(gravar ? {} : { so_ler: true }) });
  else {
    // trechos se sobrepõem bastante: balão alto cortado num trecho aparece inteiro no outro
    const alto = Math.round(W * 1.8), passo = Math.round(W * 1.1);
    const trechos = [];
    for (let y = 0; ; y += passo) {
      const y0 = Math.max(0, Math.min(y, H - alto)), y1 = Math.min(H, y0 + alto);
      trechos.push([y0, y1]);
      if (y1 >= H || trechos.length >= 30) break;
    }
    const todos = [], termos = [];
    let anterior = "", modeloUsado = modelo;
    for (let k = 0; k < trechos.length; k++) {
      const [y0, y1] = trechos[k];
      aoPasso?.(`lendo trecho ${k + 1}/${trechos.length}`);
      const c = document.createElement("canvas");
      c.width = W; c.height = y1 - y0;
      c.getContext("2d").drawImage(img, 0, y0, W, y1 - y0, 0, 0, W, y1 - y0);
      const parte = await chamarIA("traduzir", {
        pagina_id: pagina.id, modelo, imagem: c.toDataURL("image/jpeg", 0.92), parte: { i: k + 1, n: trechos.length }, contexto_extra: anterior.slice(-3000),
      });
      modeloUsado = parte.modelo || modeloUsado;
      termos.push(...(parte.termos || []));
      const hT = y1 - y0;
      for (const b of parte.baloes || []) {
        const conv = (yy, hh) => [((y0 + (yy / 100) * hT) / H) * 100, ((hh / 100) * hT / H) * 100];
        const [y, h2] = conv(b.y, b.h), [ty, th] = conv(b.ty ?? b.y, b.th || b.h);
        // distância do texto até as bordas cortadas do trecho (0 = encostado no corte)
        const topo = k > 0 ? (b.ty ?? b.y) : 100, base = k < trechos.length - 1 ? 100 - ((b.ty ?? b.y) + (b.th || b.h)) : 100;
        todos.push({ ...b, y, h: h2, ty, th, _margem: Math.min(topo, base) });
      }
      anterior += (parte.baloes || []).map((b) => `- ${b.original} => ${b.traducao}`).join("\n") + "\n";
    }
    // o mesmo texto lido em dois trechos: fica a leitura mais longe do corte
    const sobrepoe = (a, b) => {
      const ix = Math.max(0, Math.min(a.tx + a.tw, b.tx + b.tw) - Math.max(a.tx, b.tx));
      const iy = Math.max(0, Math.min(a.ty + a.th, b.ty + b.th) - Math.max(a.ty, b.ty));
      return (ix * iy) / Math.max(1e-6, Math.min(a.tw * a.th, b.tw * b.th));
    };
    const ficam = [];
    for (const b of todos.sort((a, c) => c._margem - a._margem)) if (!ficam.some((f) => sobrepoe(f, b) > 0.35)) ficam.push(b);
    ficam.sort((a, c) => a.ty - c.ty || a.tx - c.tx);
    const baloes = ficam.map(({ _margem, ...b }) => b);
    if (gravar) checar(await sb.from("tr_paginas").update({ baloes, modelo: modeloUsado, status: "traduzida", erro: null, updated_at: new Date().toISOString() }).eq("id", pagina.id));
    r = { baloes, termos, modelo: modeloUsado };
  }
  await aprenderTermos(obra, r.termos).catch(() => {});
  return r;
}

// Glossário automático: junta no glossário da obra os nomes/termos novos que a IA encontrou.
async function aprenderTermos(obra, termos) {
  if (!termos?.length || obra?.glossario_auto === false) return;
  const atual = checar(await sb.from("tr_obras").select("glossario").eq("id", obra.id).single()).glossario || "";
  const linhas = atual.split("\n").map((l) => l.trim()).filter(Boolean);
  const ja = new Set(linhas.map((l) => l.split("=")[0].trim().toLowerCase()));
  const novos = [];
  for (const t of termos) {
    const k = t.original.trim().toLowerCase();
    if (!k || ja.has(k)) continue;
    ja.add(k); novos.push(`${t.original.trim()} = ${t.traducao.trim()}`);
  }
  if (!novos.length || linhas.length >= 400) return;
  const glossario = [...linhas, ...novos].slice(0, 400).join("\n");
  checar(await sb.from("tr_obras").update({ glossario }).eq("id", obra.id));
  obra.glossario = glossario;
}

// Traduz uma página inteira, sozinha: IA -> caixas nas letras -> texto esquecido -> arte -> salva conferindo.
// jaTraduzida: a página já tem a tradução da IA (status "traduzida", não salva): aproveita em vez de pedir de novo.
async function traduzirESalvar(pagina, obra, modelo, aoPasso, { jaTraduzida = false } = {}) {
  const img = await carregarImagem(pagina.original_path);
  let r, baloes, ignorados = pagina.ignorados || [];
  try {
    // o que foi feito à mão fica; com ele na página, o resultado da IA só vai para o banco no fim (junto)
    const manuais = (pagina.baloes || []).filter((b) => b.manual);
    r = jaTraduzida
      ? { baloes: (pagina.baloes || []).filter((b) => !b.manual), modelo: pagina.modelo, termos: [] }
      : await traduzirComIA(pagina, obra, modelo, img, aoPasso, { gravar: !manuais.length });
    // ajusta as caixas às letras reais da imagem (a IA erra as posições) e tira repetidos
    baloes = juntarComManuais(manuais, semRepetidos(refinarBaloes(img, (r.baloes || []).filter((b) => querTraduzir(b, obra)))));
    // texto que a IA esqueceu (ou pôs fora do lugar): o site acha sozinho e pede a tradução só daquele pedaço
    const extra = await completarEsquecidos(pagina, obra, modelo, img, baloes, { ignorados, aoPasso });
    baloes = extra.lista;
    ignorados = [...ignorados, ...extra.ignorados].slice(-80);
    let falhas = [];
    try { falhas = await repintarArte({ ...pagina, baloes }, obra, modelo, baloes, img, { aoPasso }); }
    catch (e) { falhas = [{ tipo: "repintura", descricao: e.message }]; }
    Object.assign(pagina, { ignorados });
    const { salvo } = await salvarConferindo(pagina, obra, modelo, img, baloes, { falhas, aoPasso });
    return { ...r, baloes, relatorio: salvo.relatorio, falhas };
  } finally { URL.revokeObjectURL(img.src); }
}

// Redesenha com a IA de imagem a arte embaixo dos textos que não estão num balão liso.
// Altera `baloes` (b.repintura). Devolve a lista de falhas (a página continua com a limpeza local nelas).
async function repintarArte(pagina, obra, modelo, baloes, img, { aoPasso, forcar = [] } = {}) {
  const ligado = repintarLigado();
  const fundos = fundosDosBaloes(img, baloes);
  const fila = [];
  baloes.forEach((b, i) => {
    const modo = modoLimpeza(b);
    if (modo === "nenhuma" || modo === "caixa" || b.costura) return;
    if (!String(b.original || "").trim() && !forcar.includes(i)) return;
    const quer = modo === "ia" || (ligado && modo === "auto" && fundos[i] === "arte") || forcar.includes(i);
    if (!quer) return;
    if (b.repintura?.chave === chaveRepintura(b) && !forcar.includes(i)) return;
    fila.push(i);
  });
  const falhas = [];
  let parar = null, feitos = 0;
  const umBalao = async (i) => {
    if (parar) return;
    const b = baloes[i];
    try {
      const prep = prepararRepintura(img, b);
      const r = await chamar("repintar", { imagem: prep.imagem, mascara: prep.mascara, modelo, dica: b.original || "" });
      if (!/^data:image\//.test(r.imagem || "")) throw new Error("a IA de imagem não devolveu imagem");
      const rem = await montarRemendo(img, prep, r.imagem);
      const path = `${usuario.id}/${obra.id}/${pagina.capitulo_id}/remendos/${pagina.id.slice(0, 8)}-${i}-${Date.now().toString(36)}.png`;
      checar(await sb.storage.from(BUCKET).upload(path, rem.blob, { upsert: true, contentType: "image/png" }));
      const antigo = b.repintura?.path;
      b.repintura = { path, x: rem.x, y: rem.y, w: rem.w, h: rem.h, chave: chaveRepintura(b) };
      if (antigo && antigo !== path) { sb.storage.from(BUCKET).remove([antigo]).catch(() => {}); cacheRemendo.delete(antigo); }
    } catch (e) {
      if (ERRO_FATAL.test(e.message)) parar = e.message;
      falhas.push({ balao: i, tipo: "repintura", descricao: `A IA de imagem não redesenhou a arte (${e.message}). Ficou a limpeza automática — confira.` });
    }
    feitos++;
    aoPasso?.(`redesenhando a arte ${feitos}/${fila.length}`);
  };
  if (fila.length) aoPasso?.(`redesenhando a arte 0/${fila.length}`);
  // 2 de cada vez (cada uma leva ~20–60 s)
  for (let k = 0; k < fila.length; k += 2) await Promise.all(fila.slice(k, k + 2).map(umBalao));
  return falhas;
}

// ---------- balão cortado entre páginas ----------
// Originais das páginas vizinhas (guarda as últimas usadas: o editor e a revisão desenham várias vezes).
const cacheOriginais = new Map();
function originalEmCache(path) {
  if (!cacheOriginais.has(path)) {
    const p = carregarImagem(path);
    p.catch(() => cacheOriginais.delete(path));
    cacheOriginais.set(path, p);
    while (cacheOriginais.size > 6) {
      const [k, v] = cacheOriginais.entries().next().value;
      cacheOriginais.delete(k); v.then((im) => URL.revokeObjectURL(im.src)).catch(() => {});
    }
  }
  return cacheOriginais.get(path);
}
async function linhasVizinhas(pagina) {
  const rows = checar(await sb.from("tr_paginas").select("*").eq("capitulo_id", pagina.capitulo_id).in("ordem", [pagina.ordem - 1, pagina.ordem + 1]));
  return { cima: rows.find((r) => r.ordem === pagina.ordem - 1) || null, baixo: rows.find((r) => r.ordem === pagina.ordem + 1) || null };
}
// Desenha a página; se algum balão continua na página vizinha, monta as duas juntas para ele sair inteiro.
async function renderizarPagina(pagina, img, baloes, obra, maiusculas, vizinhas = null, retoques = null) {
  const prec = precisaVizinhas(baloes);
  let cima = null, baixo = null;
  if (prec.cima || prec.baixo) {
    let v = vizinhas;
    if (!v || (prec.cima && v.cima === undefined) || (prec.baixo && v.baixo === undefined)) {
      const rows = await linhasVizinhas(pagina);
      v = {
        cima: prec.cima && rows.cima ? await originalEmCache(rows.cima.original_path).catch(() => null) : null,
        baixo: prec.baixo && rows.baixo ? await originalEmCache(rows.baixo.original_path).catch(() => null) : null,
      };
    }
    cima = prec.cima ? v.cima || null : null;
    baixo = prec.baixo ? v.baixo || null : null;
  }
  const q = montarQuadro(img, baloes, { cima, baixo });
  // retoques ficam em % da página: passa para pixels do quadro montado (a página começa em q.topo)
  const W = img.naturalWidth || img.width;
  const ret = (retoques || pagina.retoques || []).map((t) => ({
    ...t, r: ((Number(t.r) || 1) / 100) * W,
    pts: (t.pts || []).map(([x, y]) => [(x / 100) * W, q.topo + (y / 100) * q.altura]),
  }));
  const canvas = await renderizar(q.fonte, q.baloes, { ...opcoesRender(obra, maiusculas), retoques: ret });
  return recortarPagina(canvas, q);
}

// Depois de mexer numa página, leva as mudanças dos balões cortados para a parte deles na página vizinha.
async function sincronizarCostura(pagina, baloes, obra, img) {
  const meus = baloes.filter((b) => b.costura);
  const rows = await linhasVizinhas(pagina);
  const W = img.naturalWidth || img.width, hEsta = img.naturalHeight || img.height;
  for (const [row, emBaixo] of [[rows.cima, false], [rows.baixo, true]]) {
    if (!row || !(row.baloes || []).some((b) => b.costura)) continue;
    const imgV = await originalEmCache(row.original_path);
    const hV = (imgV.naturalHeight || imgV.height) * (W / (imgV.naturalWidth || imgV.width));
    let mudou = false;
    const novos = [];
    for (const b of row.baloes || []) {
      if (!b.costura) { novos.push(b); continue; }
      const meu = meus.find((x) => x.costura === b.costura);
      const prec = precisaVizinhas([b]);
      const apontaParaMim = emBaixo ? prec.cima : prec.baixo;
      if (!meu) { if (apontaParaMim) mudou = true; else novos.push(b); continue; } // apagado aqui: some lá também
      const conv = { ...paraVizinha(meu, hEsta, hV, emBaixo), repintura: b.repintura || null };
      if (!conv.repintura) delete conv.repintura;
      const igual = (a, c) => JSON.stringify(a, (k, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)) === JSON.stringify(c, (k, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v));
      if (!igual(conv, b)) mudou = true;
      novos.push(conv);
    }
    if (mudou) await salvarImagemTraduzida({ ...row, baloes: novos }, obra, { img: imgV, status: row.status });
  }
}

// Formato da imagem final: WebP (~40% menor que JPEG na mesma qualidade: carrega mais rápido no
// Better Mangá e gasta menos do tráfego do plano grátis). JPEG se o navegador não gerar WebP.
let formatoCache = null;
function formatoSaida() {
  if (formatoCache) return formatoCache;
  let webp = false;
  try { const c = document.createElement("canvas"); c.width = c.height = 2; webp = c.toDataURL("image/webp").startsWith("data:image/webp"); } catch { webp = false; }
  formatoCache = webp ? { tipo: "image/webp", ext: "webp", qualidade: 0.9 } : { tipo: "image/jpeg", ext: "jpg", qualidade: 0.92 };
  return formatoCache;
}

// Gera a imagem final, guarda no armazenamento e atualiza a página no banco.
async function salvarImagemTraduzida(pagina, obra, { img: imgPronta, status, revisao, vizinhas = null } = {}) {
  const img = imgPronta || await carregarImagem(pagina.original_path);
  const canvas = await renderizarPagina(pagina, img, pagina.baloes || [], obra, pagina.maiusculas, vizinhas);
  if (!imgPronta) URL.revokeObjectURL(img.src);
  const fmt = formatoSaida();
  const blob = await canvasParaBlob(canvas, fmt.tipo, fmt.qualidade);
  const path = `${usuario.id}/${obra.id}/${pagina.capitulo_id}/traduzidas/${String(pagina.ordem).padStart(3, "0")}-${pagina.id.slice(0, 8)}-${Date.now().toString(36)}.${fmt.ext}`;
  checar(await sb.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: fmt.tipo }));
  const dados = { traduzida_path: path, status: status || "salva", baloes: pagina.baloes, updated_at: new Date().toISOString() };
  if (revisao !== undefined) dados.revisao = revisao;
  if (Array.isArray(pagina.retoques)) dados.retoques = pagina.retoques;
  if (Array.isArray(pagina.ignorados)) dados.ignorados = pagina.ignorados;
  if (typeof pagina.manual === "boolean") dados.manual = pagina.manual;
  checar(await sb.from("tr_paginas").update(dados).eq("id", pagina.id));
  if (pagina.traduzida_path && pagina.traduzida_path !== path) {
    sb.storage.from(BUCKET).remove([pagina.traduzida_path]).catch(() => {});
    cacheUrl.delete(pagina.traduzida_path);
  }
  pagina.traduzida_path = path;
  return { path, relatorio: canvas.relatorio || [] };
}

// Problemas que o próprio site consegue ver, sem IA.
function problemasLocais(relatorio, baloes, obra = null) {
  const lista = [];
  relatorio.forEach((r) => {
    const b = baloes[r.indice];
    if (!b) return;
    for (const t of problemasDeTexto(b, obra)) lista.push({ balao: r.indice, tipo: "traducao", descricao: `Confira: ${t}.` });
    if (b.sem_letras && !b.manual && !b.costura) lista.push({ balao: r.indice, tipo: "posicao", descricao: "Não achei o texto original embaixo desta tradução: confira se ela está no lugar certo." });
    if (r.vazio && b.original) lista.push({ balao: r.indice, tipo: "vazio", descricao: "Balão sem tradução." });
    if (r.restos) lista.push({ balao: r.indice, tipo: "sobrou_original", descricao: "Pode ter sobrado texto original perto deste balão." });
    if (!r.coube) lista.push({ balao: r.indice, tipo: "layout", descricao: `O texto não coube no balão (fonte no mínimo: ${r.tamanho}px). Encurte o texto ou aumente a caixa.` });
    else if (r.pequeno) lista.push({ balao: r.indice, tipo: "layout", descricao: `A tradução ficou bem menor que o texto original (fonte ${r.tamanho}px): encurte o texto.` });
    if (r.arte && !r.repintado && !r.vazio && modoLimpeza(b) === "auto" && repintarLigado()) lista.push({ balao: r.indice, tipo: "arte", descricao: "Texto sobre o desenho apagado só pela limpeza automática (sem redesenho da IA). Confira." });
  });
  return lista;
}

// Revisão completa de uma página, em rodadas: redesenha a arte → salva → a IA compara original x traduzida →
// aplica as correções → redesenha o que precisar → salva → a IA confere de novo (até 3 vezes).
// Resultado: "revisada" (tudo certo) ou "atencao" (sobrou algo para conferir).
const RODADAS_REVISAO = 3;
async function revisarPagina(pagina, obra, modelo, aoPasso) {
  if (!pagina.baloes?.length && !PRONTAS.includes(pagina.status)) throw new Error("Traduza a página antes de revisar.");
  const img = await carregarImagem(pagina.original_path);
  try {
    let baloes = (pagina.baloes || []).map((b) => ({ ...b }));
    // caixas brancas que a revisão antiga colocava sobre o desenho: volta para apagar/redesenhar
    for (const b of baloes) if (b.limpeza === "caixa" && b.ampliado >= 1) { b.limpeza = "auto"; delete b.ampliado; }
    const corrigidos = [];
    // textos que a obra não quer traduzidos (feitos pela IA): voltam ao original
    const fora = baloes.filter((b) => String(b.original || "").trim() && !querTraduzir(b, obra));
    if (fora.length) {
      baloes = baloes.filter((b) => !fora.includes(b));
      fora.forEach((b) => descartarRemendo(b));
      corrigidos.push(...fora.map((b) => ({ tipo: "desnecessario", descricao: `“${b.original}” não precisa de tradução — voltou ao original.` })));
    }
    // texto que ficou sem tradução (balão esquecido): o detector acha, a IA traduz só aquele pedaço
    let ignorados = pagina.ignorados || [];
    const extra = await completarEsquecidos(pagina, obra, modelo, img, semRepetidos(baloes), { ignorados, aoPasso });
    baloes = extra.lista;
    corrigidos.push(...extra.novos.map((b) => ({ tipo: "faltando", descricao: `Texto que tinha ficado sem tradução foi traduzido: “${b.traducao}”.` })));
    if (extra.movidos) corrigidos.push({ tipo: "posicao", descricao: `${extra.movidos} tradução(ões) fora do lugar foram levadas para o texto certo.` });
    ignorados = [...ignorados, ...extra.ignorados].slice(-80);
    let falhas = [], salvo = null, r = null, aplicados = [];
    for (let rodada = 1; ; rodada++) {
      const nome = rodada > 1 ? ` (${rodada}ª rodada)` : "";
      falhas = await repintarArte(pagina, obra, modelo, baloes, img, { aoPasso: (t) => aoPasso?.(t + nome) });
      aoPasso?.("salvando" + nome);
      salvo = await salvarImagemTraduzida({ ...pagina, baloes, ignorados }, obra, { img });
      // o que dá para ver sem IA: sobra de texto num balão liso -> amplia a área de limpeza
      let mudou = false;
      const fundos = fundosDosBaloes(img, baloes);
      for (const x of salvo.relatorio) {
        const b = baloes[x.indice];
        if (x.restos && b && modoLimpeza(b) === "auto" && fundos[x.indice] === "liso" && (b.ampliado || 0) < 3) { ampliarLimpeza(b); mudou = true; }
      }
      if (mudou) salvo = await salvarImagemTraduzida({ ...pagina, baloes, ignorados }, obra, { img });
      if (rodada > RODADAS_REVISAO) break;
      aoPasso?.("IA revisando" + nome);
      r = await chamarIA("revisar", { pagina_id: pagina.id, modelo });
      aplicados = aplicarRevisao(r, baloes, fundos);
      if (baloes.some((b) => b._remover)) {
        baloes.filter((b) => b._remover).forEach((b) => descartarRemendo(b));
        baloes = baloes.filter((b) => !b._remover);
      }
      const novos = (r.faltando || []).filter((b) => querTraduzir(b, obra));
      if (novos.length) {
        baloes = baloes.concat(refinarBaloes(img, novos));
        aplicados.push(...novos.map(() => ({ tipo: "faltando", descricao: "Texto que faltava foi adicionado." })));
      }
      if (!aplicados.length) break;
      corrigidos.push(...aplicados);
      aoPasso?.("corrigindo" + nome);
    }
    const locais = problemasLocais(salvo.relatorio, baloes, obra);
    const daIA = (r?.problemas || []).filter((p) => !aplicados.includes(p));
    const pendentes = [...locais, ...falhas, ...daIA];
    const revisao = { quando: new Date().toISOString(), nota: r?.nota, modelo: r?.modelo, corrigidos, pendentes };
    const status = pendentes.length ? "atencao" : "revisada";
    checar(await sb.from("tr_paginas").update({ status, revisao }).eq("id", pagina.id));
    Object.assign(pagina, { baloes, status, revisao, ignorados });
    await sincronizarCostura(pagina, baloes, obra, img).catch(() => {});
    return { status, revisao };
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

// O que a obra quer traduzido (falas sempre; placas e efeitos sonoros conforme a obra).
function querTraduzir(b, obra) {
  if (b.tipo === "sfx") return obra?.traduzir_sfx === true;
  if (b.tipo === "placa") return obra?.traduzir_placas !== false;
  return true;
}
function descartarRemendo(b) {
  if (b.repintura?.path) { sb.storage.from(BUCKET).remove([b.repintura.path]).catch(() => {}); cacheRemendo.delete(b.repintura.path); }
}

// Aplica nos balões as correções que a IA da revisão apontou. Devolve as que foram aplicadas.
function aplicarRevisao(r, baloes, fundos) {
  const aplicados = [];
  for (const p of r.problemas || []) {
    const b = p.balao != null ? baloes[p.balao] : null;
    if (!b || b._remover) continue;
    if (b.manual && (p.tipo === "desnecessario" || p.tipo === "traducao" || p.tipo === "layout")) {
      // feito à mão: a revisão só sugere (fica na lista para você conferir)
      if (p.tipo === "traducao" && p.correcao) p.descricao = `${p.descricao || "Tradução"} — sugestão: “${p.correcao}”`;
      continue;
    }
    if (p.tipo === "desnecessario" && String(b.original || "").trim()) {
      if (!p.descricao) p.descricao = "Texto que não precisava de tradução voltou ao original.";
      b._remover = true; aplicados.push(p);
    } else if (p.tipo === "traducao" && p.correcao && p.correcao.trim() !== String(b.traducao || "").trim()) {
      b.traducao = p.correcao; aplicados.push(p);
    } else if (p.tipo === "sobrou_original") {
      const modo = modoLimpeza(b);
      if (modo === "nenhuma") continue;
      if (modo === "caixa") { b.limpeza = "auto"; aplicados.push(p); continue; }
      if (fundos[p.balao] === "liso" && modo !== "ia") {
        if ((b.ampliado || 0) < 3) { ampliarLimpeza(b); aplicados.push(p); }
        else if (repintarLigado()) { b.limpeza = "ia"; aplicados.push(p); }
      } else if (repintarLigado() && (b.repintar_maior || 0) < 2) {
        // sobre o desenho: a IA de imagem redesenha de novo, numa área maior
        b.repintar_maior = (b.repintar_maior || 0) + (b.repintura ? 1 : 0);
        if (!b.repintura) ampliarLimpeza(b);
        b.repintura = null;
        aplicados.push(p);
      }
    } else if (p.tipo === "mancha" && repintarLigado() && modoLimpeza(b) !== "nenhuma") {
      // apagado ficou feio (mancha/caixa/fundo que não combina): a IA de imagem redesenha
      if (b.repintura) {
        if ((b.repintar_maior || 0) >= 2) continue;
        b.repintar_maior = (b.repintar_maior || 0) + 1;
      }
      b.limpeza = "ia"; b.repintura = null;
      aplicados.push(p);
    } else if (p.tipo === "layout") {
      b.livre = false;
      if (p.correcao && p.correcao.trim() !== String(b.traducao || "").trim() && p.correcao.length < String(b.traducao || "").length) b.traducao = p.correcao;
      else if ((b.escala || 1) > 0.65) b.escala = Math.round((b.escala || 1) * 0.88 * 100) / 100;
      else continue;
      aplicados.push(p);
    }
  }
  return aplicados;
}

function ampliarLimpeza(b) {
  const tx = b.tw ? b.tx : b.x, ty = b.tw ? b.ty : b.y, tw = b.tw || b.w, th = b.th || b.h;
  const fx = tw * 0.2, fy = th * 0.25;
  b.tx = Math.max(0, tx - fx); b.ty = Math.max(0, ty - fy);
  b.tw = Math.min(100 - b.tx, tw + fx * 2); b.th = Math.min(100 - b.ty, th + fy * 2);
  b.ampliado = (b.ampliado || 0) + 1;
}

// ---------- precisão: textos que ficaram sem tradução, conferências locais, trabalho feito à mão ----------
// Letras de coreano, japonês ou chinês que sobraram na tradução.
const OUTRA_ESCRITA = /[\u1100-\u11ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const soLetras = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, "");

// Glossário da obra em pares [original, tradução] (só letras, para comparar).
const cacheGlossario = new Map();
function paresGlossario(texto) {
  if (!texto) return [];
  if (!cacheGlossario.has(texto)) {
    const pares = String(texto).split("\n").map((l) => l.split("=")).filter((p) => p.length === 2)
      .map(([o, t]) => [soLetras(o), soLetras(t), t.trim()]).filter(([o, t]) => o.length >= 2 && t.length >= 2 && o !== t);
    if (cacheGlossario.size > 20) cacheGlossario.clear();
    cacheGlossario.set(texto, pares);
  }
  return cacheGlossario.get(texto);
}

// Problemas no texto que dá para ver sem IA.
function problemasDeTexto(b, obra) {
  const lista = [];
  const t = String(b.traducao || "").trim(), o = String(b.original || "").trim();
  if (!t) return lista;
  if (o && soLetras(o).length >= 3 && soLetras(o) === soLetras(t) && !/^(\p{Lu}[\p{Ll}]+\s*)+$/u.test(o)) lista.push("a tradução está igual ao original");
  if (OUTRA_ESCRITA.test(t) && !/corean|japon|chin/i.test(obra?.idioma_destino || "")) lista.push("sobrou letra do idioma original na tradução");
  // tradução bem mais curta (pedaço esquecido) ou bem mais longa que o original (só dá para medir em texto latino)
  if (o.length >= 25 && !OUTRA_ESCRITA.test(o)) {
    const proporcao = t.length / o.length;
    if (proporcao < 0.35) lista.push("a tradução parece incompleta (bem mais curta que o original)");
    else if (proporcao > 2.6) lista.push("a tradução ficou bem mais longa que o original");
  }
  // nome/termo do glossário que aparece no original mas não na tradução
  const lo = soLetras(o), lt = soLetras(t);
  if (lo) for (const [go, gt, nome] of paresGlossario(obra?.glossario)) {
    if (lo.includes(go) && !lt.includes(gt)) { lista.push(`o glossário pede “${nome}”`); break; }
  }
  return lista;
}

// Caixa do texto original (ou do balão) em %, para comparar balões.
const caixaPct = (b) => (b.tw ? { x: b.tx, y: b.ty, w: b.tw, h: b.th } : { x: b.x, y: b.y, w: b.w, h: b.h });
function sobreposicao(a, b) {
  const p = caixaPct(a), q = caixaPct(b);
  const ix = Math.max(0, Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x));
  const iy = Math.max(0, Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y));
  return (ix * iy) / Math.max(1e-6, Math.min(p.w * p.h, q.w * q.h));
}
// Põe cada balão novo na ordem de leitura (de cima para baixo) da lista.
function inserirEmOrdem(lista, novos) {
  const res = [...lista];
  for (const n of novos) {
    const y = n.ty ?? n.y;
    let k = res.findIndex((b) => (b.ty ?? b.y) > y + 0.5);
    if (k < 0) k = res.length;
    res.splice(k, 0, n);
  }
  return res;
}
// Tradução nova da IA + balões feitos/ajustados à mão: os da mão ficam; os da IA em cima deles saem.
function juntarComManuais(manuais, novos) {
  if (!manuais.length) return novos;
  return inserirEmOrdem(novos.filter((n) => !manuais.some((m) => sobreposicao(m, n) > 0.3)), manuais);
}

// Imagem (ou canvas) -> contexto 2D para ler os pixels.
function contextoDe(img) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  if (img instanceof HTMLCanvasElement) return { ctx: img.getContext("2d", { willReadFrequently: true }), W, H };
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  return { ctx, W, H };
}
const contextoDaPagina = (baloes) => baloes.filter((b) => b.traducao).map((b) => `- ${b.original || "?"} => ${b.traducao}`).join("\n").slice(-2500);

// Pede à IA a tradução de um texto só (recorte em volta dele). caixa em pixels da imagem.
async function traduzirRecorte(pagina, modelo, img, caixa, baloes, extra = {}) {
  const rec = recorteEmVolta(img, caixa);
  return await chamarIA("traduzir_balao", { pagina_id: pagina.id, modelo, imagem: rec.url, contexto: contextoDaPagina(baloes), ...extra });
}

// Quanto dois textos se parecem (0 a 1), pelas duplas de letras.
function parecido(a, b) {
  const x = soLetras(a), y = soLetras(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const duplas = (t) => { const m = new Map(); for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const A = duplas(x), B = duplas(y);
  let comum = 0;
  for (const [k, v] of A) comum += Math.min(v, B.get(k) || 0);
  return (2 * comum) / (x.length + y.length - 2);
}
// A IA às vezes devolve o mesmo balão duas vezes: fica o primeiro.
function semRepetidos(baloes) {
  const fica = [];
  for (const b of baloes) if (!fica.some((f) => sobreposicao(f, b) > 0.6 && parecido(f.original, b.original) > 0.6)) fica.push(b);
  return fica;
}

// Depois da IA: o detector local procura letras que nenhum balão cobre (balão esquecido) e a IA traduz
// só aquele recorte. Se a IA tinha posto a tradução desse texto num lugar sem letras, ela é levada para
// o texto certo (em vez de repetir). O que a IA disser que não precisa de tradução vai para "ignorados"
// (não volta a ser procurado). Devolve { lista (balões já com os novos), novos, movidos, ignorados }.
async function completarEsquecidos(pagina, obra, modelo, img, baloes, { ignorados = [], bordas = true, limite = 12, aoPasso } = {}) {
  const lista = baloes.map((b) => ({ ...b }));
  let achados = [];
  try {
    const { ctx, W, H } = contextoDe(img);
    achados = textosSemTraducao(ctx, W, H, lista, ignorados, { bordas }).slice(0, limite);
  } catch { return { lista, novos: [], movidos: 0, ignorados: [] }; }
  const novos = [], ign = [], movidos = [];
  for (let k = 0; k < achados.length; k++) {
    const bl = achados[k];
    aoPasso?.(`conferindo texto sem tradução ${k + 1}/${achados.length}`);
    let r;
    try { r = await traduzirRecorte(pagina, modelo, img, bl.px, lista.concat(novos)); }
    catch (e) { if (ERRO_FATAL.test(e.message || "")) throw e; continue; }
    const marca = { ...bl.pct };
    if (r.ignorar || !String(r.traducao || "").trim()) { ign.push({ ...marca, motivo: String(r.motivo || "").slice(0, 120), original: String(r.original || "").slice(0, 200) }); continue; }
    // tradução que a IA pôs num lugar sem letras e que é deste texto: vai para cá
    const perdido = lista.find((b) => b.sem_letras && !b.manual && !b.costura && !movidos.includes(b) && parecido(b.original, r.original) >= 0.55);
    if (perdido) {
      Object.assign(perdido, { ...marca, tx: marca.x, ty: marca.y, tw: marca.w, th: marca.h });
      for (const c of ["sem_letras", "livre", "giro_ajustado", "repintura"]) delete perdido[c];
      if (r.rotacao) perdido.rotacao = r.rotacao; else delete perdido.rotacao;
      movidos.push(perdido);
      continue;
    }
    const nb = { ...marca, tx: marca.x, ty: marca.y, tw: marca.w, th: marca.h, tipo: r.tipo || "fala", original: r.original || "", traducao: r.traducao, achado: true };
    if (r.rotacao) nb.rotacao = r.rotacao;
    if (!querTraduzir(nb, obra)) { ign.push({ ...marca, motivo: "tipo que a obra não traduz", original: nb.original }); continue; }
    novos.push(nb);
  }
  if (!novos.length && !movidos.length) return { lista, novos: [], movidos: 0, ignorados: ign };
  // ajusta às letras e ao balão os novos e os que mudaram de lugar (levando em conta os outros balões)
  const todos = refinarBaloes(img, [...lista, ...novos]);
  lista.forEach((b, i) => { if (movidos.includes(b)) lista[i] = todos[i]; });
  const ajustados = todos.slice(lista.length);
  return { lista: inserirEmOrdem(lista, ajustados), novos: ajustados, movidos: movidos.length, ignorados: ign };
}

// Quantas letras pedir na versão mais curta (excesso = quanto o texto passou do espaço).
const maxCaracteres = (texto, excesso) => Math.max(4, Math.floor((String(texto).length / Math.max(1.1, Number(excesso) || 1.3)) * 0.95));
// Tamanho para a tradução caber: se não coube, pelo excesso; se coube mas ficou bem menor que o original,
// pelo tamanho da letra (a área de cada letra cresce com o quadrado do tamanho).
function maxParaCaber(b, r) {
  const len = String(b.traducao || "").length;
  if (r && !r.coube) return maxCaracteres(b.traducao, r.excesso);
  if (r?.pequeno && r.proporcao) return Math.max(4, Math.ceil(String(b.original || "").length * 1.2), Math.floor(len * (r.proporcao / 0.75) ** 2));
  return Math.max(4, Math.floor(len * 0.8));
}
const precisaEncurtar = (r) => !!r && (!r.coube || !!r.pequeno);

// Salva a página e confere sozinho: texto que não coube vai para a IA encurtar (só texto, rápido) e a
// página é desenhada de novo; o que continuar com problema deixa a página com ⚠ (e a lista do que conferir).
async function salvarConferindo(pagina, obra, modelo, img, baloes, { vizinhas = null, falhas = [], aoPasso } = {}) {
  const revisaoDe = (pend) => (pend.length ? { quando: new Date().toISOString(), corrigidos: [], pendentes: pend } : null);
  let salvo = await salvarImagemTraduzida({ ...pagina, baloes }, obra, { img, vizinhas, revisao: revisaoDe(falhas) || undefined });
  // (balão cortado entre páginas fica de fora: as duas páginas têm que ter o mesmo texto; a revisão cuida)
  const naoCoube = salvo.relatorio.filter((x) => precisaEncurtar(x) && baloes[x.indice] && !baloes[x.indice].manual && !baloes[x.indice].costura && String(baloes[x.indice].traducao || "").trim()
    && maxParaCaber(baloes[x.indice], x) < String(baloes[x.indice].traducao).length);
  if (naoCoube.length) {
    aoPasso?.("encurtando texto que não coube");
    try {
      const r = await chamarIA("encurtar", {
        pagina_id: pagina.id, modelo,
        textos: naoCoube.map((x) => { const b = baloes[x.indice]; return { original: b.original || "", traducao: b.traducao, max: maxParaCaber(b, x) }; }),
      });
      let mudou = false;
      naoCoube.forEach((x, k) => {
        const b = baloes[x.indice], novo = String(r.textos?.[k] || "").trim();
        if (novo && novo.length < String(b.traducao).length) { b.traducao = novo; b.encurtado = true; mudou = true; }
      });
      if (mudou) salvo = await salvarImagemTraduzida({ ...pagina, baloes }, obra, { img, vizinhas, revisao: revisaoDe(falhas) || undefined });
    } catch (e) { if (ERRO_FATAL.test(e.message || "")) throw e; }
  }
  const locais = problemasLocais(salvo.relatorio, baloes, obra).filter((p) => p.tipo !== "arte");
  if (locais.length) {
    const revisao = revisaoDe([...falhas, ...locais]);
    checar(await sb.from("tr_paginas").update({ status: "atencao", revisao }).eq("id", pagina.id));
    Object.assign(pagina, { status: "atencao", revisao });
  } else Object.assign(pagina, { status: "salva" });
  Object.assign(pagina, { baloes, traduzida_path: salvo.path });
  return { salvo, locais };
}

async function telaCapitulo(id) {
  tela(h("div", { class: "carregando" }, "Carregando…"));
  const cap = checar(await sb.from("tr_capitulos").select("*, obras:tr_obras(*)").eq("id", id).single());
  const obra = cap.obras;
  let paginas = checar(await sb.from("tr_paginas").select("*").eq("capitulo_id", id).order("ordem"));

  const modelo = seletorModelo(config.modelo);
  const refazer = h("input", { type: "checkbox" });
  // páginas feitas/ajustadas à mão ficam de fora do "refazer", a não ser que você marque
  const incluirManuais = h("input", { type: "checkbox" });
  const linhaManuais = h("label", { class: "inline check", hidden: true, title: "Páginas em que você mexeu no editor (✍️)" }, incluirManuais, "refazer também as feitas à mão ✍️");
  refazer.onchange = () => (linhaManuais.hidden = !refazer.checked || !paginas.some((p) => p.manual));
  const btnTudo = h("button", { class: "btn primario" }, "Traduzir tudo e salvar");
  const progresso = h("div", { class: "progresso", hidden: true }, h("span", { class: "barra" }, h("i", {})), h("small", {}));
  const grade = h("div", { class: "grade-paginas" });

  const desenhar = () => grade.replaceChildren(...paginas.map((p) =>
    h("a", { class: `pagina st-${p.status}`, href: `#/pagina/${p.id}`, title: p.erro || (p.revisao?.pendentes || []).map((x) => x.descricao).join("\n") },
      imgAssinada(p.traduzida_path || p.original_path),
      h("span", { class: "num" }, p.ordem),
      h("span", { class: `status ${interrompida(p) ? "parou" : ""}` }, rotuloStatus(p), p.manual ? " ✍️" : ""))));
  desenhar();

  const revisarDepois = h("input", { type: "checkbox" });
  // correção automática: a IA revisa sozinha só as páginas em que o site viu problema (⚠)
  const corrigir = h("input", { type: "checkbox", checked: true });
  revisarDepois.onchange = () => (corrigir.closest("label").hidden = revisarDepois.checked);
  const btnRevisar = h("button", { class: "btn" }, "🔍 Revisar tudo");
  const atualizarProgresso = (frac, texto) => { progresso.hidden = false; $("i", progresso).style.width = `${frac * 100}%`; $("small", progresso).textContent = texto; };
  const recarregar = async () => { paginas = checar(await sb.from("tr_paginas").select("*").eq("capitulo_id", id).order("ordem")); desenhar(); };

  // envio automático ao Better Mangá (só aparece se a obra já está lá: aí vai só o capítulo)
  const enviarBM = h("input", { type: "checkbox", checked: !!obra.bettermanga_serie });
  const tituloFila = `${obra.titulo} — Cap. ${Number(cap.numero)}`;
  btnTudo.onclick = () => {
    const pendentes = paginas.filter((p) => (refazer.checked ? !p.manual || incluirManuais.checked : !PRONTAS.includes(p.status)));
    if (!pendentes.length && !(enviarBM.checked && obra.bettermanga_serie)) return aviso(refazer.checked ? "Todas as páginas foram feitas à mão (✍️). Marque “refazer também as feitas à mão” para traduzir de novo." : "Todas as páginas já estão traduzidas. Marque “refazer” para traduzir de novo.");
    adicionarFila({ tipo: "traduzir", capId: id, obraId: obra.id, titulo: tituloFila, modelo: modelo.value, revisar: revisarDepois.checked, corrigir: corrigir.checked, refazer: refazer.checked, incluirManuais: incluirManuais.checked, enviarBM: enviarBM.checked && !!obra.bettermanga_serie });
    mostrarNaFila();
  };
  btnRevisar.onclick = () => {
    if (!paginas.some((p) => PRONTAS.includes(p.status) || p.status === "traduzida")) return aviso("Nenhuma página traduzida para revisar.");
    adicionarFila({ tipo: "revisar", capId: id, obraId: obra.id, titulo: tituloFila, modelo: modelo.value, incluirRevisadas: true });
    mostrarNaFila();
  };
  // andamento vindo da fila (funciona mesmo se você sair e voltar para esta tela)
  const mostrarNaFila = () => {
    const pos = fila.findIndex((x) => x.capId === id);
    if (pos > 0 || (pos === 0 && !tarefaAtual)) atualizarProgresso(0, `Na fila: posição ${pos + 1}`);
  };
  let ultimaRecarga = 0;
  const aoFila = async (ev) => {
    if (!document.body.contains(grade)) return window.removeEventListener("tdo-fila", aoFila);
    const d = ev.detail || {};
    if (d.capId !== id) return mostrarNaFila();
    if (d.msg) atualizarProgresso(d.f / d.t, d.msg);
    if (d.fim) { atualizarProgresso(1, "Concluído ✔"); await recarregar(); return; }
    if (Date.now() - ultimaRecarga > 4000) { ultimaRecarga = Date.now(); recarregar(); }
  };
  window.addEventListener("tdo-fila", aoFila);
  mostrarNaFila();

  const maisPaginas = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
  const btnMais = h("button", { class: "btn" }, "+ Páginas");
  btnMais.onclick = () => maisPaginas.click();
  maisPaginas.onchange = async () => {
    const fim = botaoCarregando(btnMais, "Enviando…");
    try {
      const ultima = paginas.length ? Math.max(...paginas.map((p) => p.ordem)) : 0;
      await enviarPaginas(obra, id, maisPaginas.files, ultima + 1, (a, t) => (btnMais.textContent = `${a}/${t}…`));
      telaCapitulo(id);
    } catch (e) { aviso(e.message, "erro"); fim(); }
  };

  const areaExtra = h("div", {});
  // tradução à mão: abre no editor a primeira página que ainda não está pronta (ou a primeira)
  const btnMao = h("button", { class: "btn", title: "Abre o editor: você marca cada balão e escreve a tradução" }, "✍️ Traduzir à mão");
  btnMao.onclick = () => {
    const alvo = paginas.find((p) => !PRONTAS.includes(p.status)) || paginas[0];
    if (!alvo) return aviso("Envie as páginas do capítulo primeiro.");
    location.hash = `#/pagina/${alvo.id}`;
  };
  const btnJson = h("button", { class: "btn" }, "{ } JSON dos links");
  btnJson.onclick = () => { areaExtra.replaceChildren(painelJsonCapitulo(cap, obra)); areaExtra.scrollIntoView({ behavior: "smooth" }); };
  const btnBM = h("a", { class: "btn", href: `#/obra/${obra.id}/enviar/${cap.id}` }, "🚀 Enviar ao Better Mangá");

  const btnApagar = h("button", { class: "btn perigo" }, "Apagar capítulo");
  btnApagar.onclick = async () => {
    if (!confirm(`Apagar o capítulo ${Number(cap.numero)} e suas imagens?${cap.bettermanga_em ? "\n\nO que já foi enviado ao Better Mangá continua lá." : ""}`)) return;
    const fim = botaoCarregando(btnApagar, "Apagando…");
    try {
      checar(await sb.from("tr_capitulos").delete().eq("id", id));
      await apagarPasta(`${usuario.id}/${obra.id}/${id}`).catch(() => {});
      location.hash = `#/obra/${obra.id}`;
    } catch (e) { aviso(e.message, "erro"); fim(); }
  };

  tela(
    h("p", { class: "trilha" }, h("a", { href: "#/obras" }, "Obras"), " › ", h("a", { href: `#/obra/${obra.id}` }, obra.titulo), " › ", `Cap. ${Number(cap.numero)}`),
    h("div", { class: "cabecalho" },
      h("h1", {}, `Capítulo ${Number(cap.numero)}`, cap.titulo ? h("small", {}, " " + cap.titulo) : ""),
      h("div", { class: "linha" }, btnMao, btnJson, btnBM, h("a", { class: "btn", href: `#/ler/${id}` }, "📖 Ler"))),
    h("section", { class: "cartao barra-acoes" },
      h("label", { class: "inline" }, "Modelo", modelo),
      h("label", { class: "inline check" }, refazer, "refazer as já traduzidas"),
      linhaManuais,
      h("label", { class: "inline check" }, revisarDepois, "revisar todas depois de traduzir"),
      h("label", { class: "inline check", title: "Depois de traduzir, a IA revisa e corrige sozinha só as páginas em que o site achou algum problema" }, corrigir, "corrigir sozinho as páginas com ⚠"),
      obra.bettermanga_serie ? h("label", { class: "inline check", title: "A obra já está no Better Mangá: vai só este capítulo" }, enviarBM, "enviar ao Better Mangá quando terminar") : null,
      opcaoRepintar(),
      btnTudo,
      btnRevisar,
      progresso,
    ),
    areaExtra,
    grade,
    h("div", { class: "linha fim" }, btnMais, maisPaginas, btnApagar),
  );
}

// ---------- editor de página (mostra exatamente o resultado final) ----------
async function telaPagina(id) {
  tela(h("div", { class: "carregando" }, "Abrindo página…"));
  const pagina = checar(await sb.from("tr_paginas").select("*, capitulos:tr_capitulos(id, numero, obras:tr_obras(*))").eq("id", id).single());
  const cap = pagina.capitulos, obra = cap.obras;
  const vizinhas = checar(await sb.from("tr_paginas").select("id, ordem").eq("capitulo_id", cap.id).order("ordem"));
  const idx = vizinhas.findIndex((v) => v.id === id);
  const ant = vizinhas[idx - 1], prox = vizinhas[idx + 1];
  const imgOriginal = await carregarImagem(pagina.original_path);
  const W = imgOriginal.naturalWidth, H = imgOriginal.naturalHeight;
  const P = (v, T) => Math.round((v / T) * 10000) / 100;

  let baloes = (pagina.baloes || []).map((b) => ({ ...b }));
  let retoques = (pagina.retoques || []).map((t) => ({ ...t }));
  let ignorados = (pagina.ignorados || []).map((t) => ({ ...t }));
  let selecionado = null, alterado = false, verOriginal = false, relatorio = [];

  const previa = h("canvas", { class: "previa" });
  const tinta = h("canvas", { class: "tinta" }); // pincelada sendo feita (antes de ir para o desenho)
  const camada = h("div", { class: "camada" });
  const palco = h("div", { class: "palco" }, previa, tinta, camada);
  const lista = h("div", { class: "lista-baloes" });
  const caixaRevisao = h("div", { class: "revisao" });
  const infoMarcas = h("div", { class: "info-marcas", hidden: true });
  const maiusculas = h("input", { type: "checkbox" });
  const btnSalvar = h("button", { class: "btn sucesso" }, "💾 Salvar");
  const etiqueta = h("span", { class: `etiqueta st-${pagina.status}` }, STATUS[pagina.status] || pagina.status);

  // imagem original para o detector e para medir a inclinação (lida uma vez)
  let ctxOriginal = null;
  const ctxDoOriginal = () => {
    if (!ctxOriginal) {
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      ctxOriginal = c.getContext("2d", { willReadFrequently: true }); ctxOriginal.drawImage(imgOriginal, 0, 0);
    }
    return ctxOriginal;
  };

  // páginas vizinhas (só carregadas se algum balão estiver cortado entre páginas)
  let vizEditor = null;
  async function vizinhasEditor() {
    const prec = precisaVizinhas(baloes);
    if (!prec.cima && !prec.baixo) return null;
    if (!vizEditor) {
      const rows = await linhasVizinhas(pagina);
      vizEditor = {
        cima: rows.cima ? await originalEmCache(rows.cima.original_path).catch(() => null) : null,
        baixo: rows.baixo ? await originalEmCache(rows.baixo.original_path).catch(() => null) : null,
      };
    }
    return vizEditor;
  }

  // ----- desfazer / refazer (balões, retoques e textos ignorados) -----
  const estado = () => JSON.stringify({ b: baloes, r: retoques, i: ignorados });
  const pilhaDesfazer = [], pilhaRefazer = [];
  let estavel = estado(), ultimaMudanca = 0, tFixar = null;
  function marcar() {
    alterado = true; btnSalvar.classList.add("pulsar");
    const agora = Date.now();
    if (agora - ultimaMudanca > 600) { pilhaDesfazer.push(estavel); if (pilhaDesfazer.length > 80) pilhaDesfazer.shift(); pilhaRefazer.length = 0; }
    ultimaMudanca = agora;
    clearTimeout(tFixar);
    tFixar = setTimeout(() => { estavel = estado(); atualizarHistorico(); }, 550);
    atualizarHistorico();
  }
  function voltarPara(e) {
    const o = JSON.parse(e);
    baloes = o.b || []; retoques = o.r || []; ignorados = o.i || [];
    estavel = e; ultimaMudanca = 0;
    if (selecionado != null && selecionado >= baloes.length) selecionado = null;
    abertos.clear();
    alterado = true; btnSalvar.classList.add("pulsar");
    desenharCamada(); desenharLista(); agendar(0); atualizarHistorico(); atualizarFerramentas();
  }
  function desfazer() {
    clearTimeout(tFixar);
    const atual = estado();
    let alvo = pilhaDesfazer.pop();
    while (alvo === atual && pilhaDesfazer.length) alvo = pilhaDesfazer.pop();
    if (alvo == null || alvo === atual) return aviso("Nada para desfazer.");
    pilhaRefazer.push(atual); voltarPara(alvo);
  }
  function refazer() {
    clearTimeout(tFixar);
    const alvo = pilhaRefazer.pop();
    if (alvo == null) return aviso("Nada para refazer.");
    pilhaDesfazer.push(estado()); voltarPara(alvo);
  }
  const btnDesfazer = h("button", { class: "btn", title: "Desfazer (Ctrl+Z)", onclick: () => desfazer() }, "↶");
  const btnRefazer = h("button", { class: "btn", title: "Refazer (Ctrl+Y)", onclick: () => refazer() }, "↷");
  function atualizarHistorico() {
    btnDesfazer.disabled = !pilhaDesfazer.length && estado() === estavel;
    btnRefazer.disabled = !pilhaRefazer.length;
  }

  // ----- prévia (o mesmo desenho que vai para a imagem final) -----
  let pedido = 0, timer = null;
  async function redesenhar() {
    const meu = ++pedido;
    const c = verOriginal ? null : await renderizarPagina(pagina, imgOriginal, baloes, obra, maiusculas.checked, await vizinhasEditor(), retoques);
    if (meu !== pedido) return;
    if (previa.width !== W || previa.height !== H) { previa.width = W; previa.height = H; }
    const ctx = previa.getContext("2d");
    if (c) { ctx.drawImage(c, 0, 0); relatorio = c.relatorio || []; }
    else ctx.drawImage(imgOriginal, 0, 0);
    tinta.getContext("2d").clearRect(0, 0, tinta.width, tinta.height);
    marcarProblemas();
  }
  const agendar = (ms = 180) => { clearTimeout(timer); timer = setTimeout(redesenhar, ms); };

  // o que conferir em cada balão (sem IA): sobra do original, texto que não coube, tradução suspeita
  function motivos(i) {
    const r = relatorio[i], b = baloes[i], l = [];
    if (!b) return l;
    if (r?.restos) l.push("pode ter sobrado texto original");
    if (r && !r.coube) l.push(`o texto não coube (fonte ${r.tamanho}px)`);
    else if (r?.pequeno) l.push(`ficou bem menor que o original (fonte ${r.tamanho}px)`);
    if (!String(b.traducao || "").trim() && (String(b.original || "").trim() || b.manual)) l.push("sem tradução");
    l.push(...problemasDeTexto(b, obra));
    return l;
  }
  function marcarProblemas() {
    camada.querySelectorAll(".balao").forEach((d, i) => {
      const m = motivos(i);
      d.classList.toggle("problema", m.length > 0);
      d.title = m.join(" · ");
    });
    lista.querySelectorAll(".item").forEach((d, i) => {
      const a = d.querySelector(".aviso-item");
      if (!a) return;
      a.replaceChildren(motivos(i).map((t) => `⚠ ${t}`).join(" · "));
      // não coube: a IA faz uma versão mais curta, do tamanho que cabe
      const r = relatorio[i];
      if (precisaEncurtar(r) && String(baloes[i]?.traducao || "").trim()) {
        const bt = h("button", { class: "link", type: "button" }, "✂ encurtar com IA");
        bt.onclick = (ev) => { ev.stopPropagation(); encurtarBalao(i, bt); };
        a.append(" ", bt);
      }
    });
  }
  async function encurtarBalao(i, btn) {
    const b = baloes[i], r = relatorio[i];
    if (!b) return;
    const fim = botaoCarregando(btn, "encurtando…");
    try {
      const res = await chamarIA("encurtar", { pagina_id: pagina.id, modelo: modelo.value, textos: [{ original: b.original || "", traducao: b.traducao, max: maxParaCaber(b, r) }] });
      const novo = String(res.textos?.[0] || "").trim();
      if (!novo || novo.length >= String(b.traducao).length) aviso("A IA não conseguiu deixar mais curto. Tente diminuir o tamanho ou aumentar a caixa.", "erro");
      else { b.traducao = novo; b.manual = true; marcar(); desenharLista(); agendar(0); aviso(`Nova versão: “${novo}”`); }
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  }

  // ----- textos da página que nenhum balão cobre (caixas laranja) -----
  let blocosPagina = null, marcas = [];
  const btnIAMarcas = h("button", { class: "btn mini", type: "button" }, "✨ traduzir com IA");
  function atualizarMarcas() {
    try {
      if (!blocosPagina) blocosPagina = blocosDeTexto(ctxDoOriginal(), W, H);
      marcas = filtrarSemTraducao(blocosPagina, ctxDoOriginal(), W, H, baloes, ignorados, { bordas: true });
    } catch { marcas = []; }
    infoMarcas.hidden = !marcas.length;
    infoMarcas.replaceChildren(...(marcas.length
      ? [h("span", {}, `🔎 ${marcas.length} texto(s) sem tradução (caixa laranja): toque na caixa para traduzir você mesmo, no ✕ se não precisa, ou `), btnIAMarcas]
      : []));
  }
  btnIAMarcas.onclick = async () => {
    if (!marcas.length) return;
    const fim = botaoCarregando(btnIAMarcas, "Traduzindo…");
    try {
      const extra = await completarEsquecidos(pagina, obra, modelo.value, imgOriginal, baloes, { ignorados, limite: 15, aoPasso: (t) => (btnIAMarcas.textContent = t + "…") });
      baloes = extra.lista;
      ignorados = [...ignorados, ...extra.ignorados].slice(-80);
      abertos.clear();
      marcar(); desenharCamada(); desenharLista(); agendar(0);
      aviso(`${extra.novos.length} texto(s) traduzido(s)${extra.ignorados.length ? `, ${extra.ignorados.length} sem necessidade de tradução` : ""}. Confira e salve.`);
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  // ----- caixas arrastáveis -----
  function desenharCamada() {
    atualizarMarcas();
    camada.replaceChildren(
      ...baloes.map((b, i) => {
        const div = h("div", { class: `balao ${selecionado === i ? "sel" : ""}` },
          h("span", { class: "alca" }), h("span", { class: "giro", title: "Arraste para girar o texto" }), h("span", { class: "n" }, i + 1));
        posicionar(div, b);
        arrastar(div, b, i);
        return div;
      }),
      ...marcas.map((m) => {
        const x = h("button", { class: "x", type: "button", title: "Não precisa de tradução (não marcar mais)" }, "✕");
        const d = h("div", { class: "marca-texto", title: "Texto sem tradução: toque para criar o balão" }, x);
        Object.assign(d.style, { left: m.pct.x + "%", top: m.pct.y + "%", width: m.pct.w + "%", height: m.pct.h + "%" });
        d.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        d.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (ev.target === x) { ignorados.push({ ...m.pct, motivo: "você marcou que não precisa", original: "" }); marcar(); desenharCamada(); return; }
          criarBalao(m.px, m.px);
        });
        return d;
      }));
    camada.hidden = verOriginal;
    marcarProblemas();
  }

  function posicionar(div, b) {
    Object.assign(div.style, { left: b.x + "%", top: b.y + "%", width: b.w + "%", height: b.h + "%", transform: b.rotacao ? `rotate(${b.rotacao}deg)` : "" });
  }
  // giro com "ímã" em 0°, ±45°, ±90° e 180°
  const ima = (g) => { for (const a of [0, 45, -45, 90, -90, 180, -180]) if (Math.abs(g - a) < 4) return a === -180 ? 180 : a; return Math.round(g); };

  function arrastar(div, b, i) {
    div.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      selecionar(i);
      const redim = ev.target.classList.contains("alca");
      const girar = ev.target.classList.contains("giro");
      const rect = camada.getBoundingClientRect();
      const x0 = ev.clientX, y0 = ev.clientY, b0 = { ...b };
      div.setPointerCapture(ev.pointerId);
      const mover = (e) => {
        const dx = ((e.clientX - x0) / rect.width) * 100, dy = ((e.clientY - y0) / rect.height) * 100;
        if (girar) {
          const cx = rect.left + ((b.x + b.w / 2) / 100) * rect.width, cy = rect.top + ((b.y + b.h / 2) / 100) * rect.height;
          b.rotacao = ima((Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI + 90);
          b.giro_ajustado = true;
          const campo = lista.querySelector(`.item:nth-child(${i + 1}) .campo-giro`);
          if (campo) campo.valor(b.rotacao);
        } else if (redim) {
          // no texto girado, o puxador segue o giro da caixa
          const t = ((b.rotacao || 0) * Math.PI) / 180;
          const pxW = ((e.clientX - x0) * Math.cos(t) + (e.clientY - y0) * Math.sin(t)) / rect.width * 100;
          const pxH = (-(e.clientX - x0) * Math.sin(t) + (e.clientY - y0) * Math.cos(t)) / rect.height * 100;
          b.w = Math.max(2, Math.min(100 - b.x, b0.w + (b.rotacao ? pxW : dx)));
          b.h = Math.max(1, Math.min(100 - b.y, b0.h + (b.rotacao ? pxH : dy)));
        } else if (b.costura) { b.x = Math.max(0, Math.min(100 - b.w, b0.x + dx)); b.y = b0.y + dy; } // balão cortado pode passar da borda
        else { b.x = Math.max(0, Math.min(100 - b.w, b0.x + dx)); b.y = Math.max(0, Math.min(100 - b.h, b0.y + dy)); }
        posicionar(div, b);
        b.livre = true; // posição escolhida por você: o texto fica nesta caixa, sem seguir o formato do balão
        b.manual = true;
        marcar(); agendar(250);
      };
      const soltar = () => { div.removeEventListener("pointermove", mover); div.removeEventListener("pointerup", soltar); agendar(0); };
      div.addEventListener("pointermove", mover);
      div.addEventListener("pointerup", soltar);
    });
  }

  function selecionar(i) {
    selecionado = i;
    camada.querySelectorAll(".balao").forEach((d, j) => d.classList.toggle("sel", j === i));
    lista.querySelectorAll(".item").forEach((d, j) => d.classList.toggle("sel", j === i));
  }
  function focarItem(i, escrever = false) {
    const it = lista.children[i];
    if (!it) return;
    it.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (escrever) setTimeout(() => it.querySelector("textarea")?.focus(), 300);
  }

  // ----- ferramentas: mover, novo balão (toque/arraste), pincéis de retoque -----
  const FERRAMENTAS = {
    mover: ["✋", "Mover", "Arraste a caixa para mover o texto; puxe o canto amarelo para mudar o tamanho e a bolinha de cima para girar. Vermelho = algo para conferir; laranja = texto sem tradução."],
    balao: ["＋", "Balão", "Toque dentro de um balão para escrever a tradução dele. Texto fora de balão (sobre o desenho): arraste o dedo por cima do texto todo."],
    apagar: ["🧽", "Apagar", "Passe o dedo onde sobrou letra ou mancha: o site preenche com o que está em volta."],
    pintar: ["🖌", "Pintar", "Pinta com a cor escolhida. 💧 pega a cor de um ponto da página."],
    original: ["↩", "Original", "Passe o dedo onde algo foi apagado sem querer: volta a imagem original naquele lugar."],
  };
  let ferramenta = "mover", corPincel = "#ffffff", raioPincel = 1.2; // raio em % da largura da página
  const botoesFerr = {};
  const dica = h("p", { class: "dica" });
  const tamPincel = h("input", { type: "range", min: 0.3, max: 6, step: 0.1, value: raioPincel, title: "Tamanho do pincel" });
  tamPincel.oninput = () => (raioPincel = Number(tamPincel.value));
  const corInput = h("input", { type: "color", value: corPincel, title: "Cor do pincel" });
  corInput.oninput = () => (corPincel = corInput.value);
  const btnConta = h("button", { class: "btn mini", type: "button", title: "Pegar a cor de um ponto da página" }, "💧");
  const btnLimparRet = h("button", { class: "link perigo", type: "button" }, "tirar retoques");
  btnLimparRet.onclick = () => {
    if (!retoques.length) return aviso("Nenhum retoque nesta página.");
    if (!confirm(`Tirar os ${retoques.length} retoque(s) desta página?`)) return;
    retoques = []; marcar(); agendar(0); atualizarFerramentas();
  };
  const opcoesPincel = h("span", { class: "opcoes-pincel" }, h("label", { class: "check" }, "tamanho", tamPincel), corInput, btnConta, btnLimparRet);
  const barraFerr = h("div", { class: "ferramentas" },
    ...Object.entries(FERRAMENTAS).map(([k, [ico, nome]]) => (botoesFerr[k] = h("button", { class: "btn mini", type: "button", onclick: () => escolherFerramenta(k) }, `${ico} ${nome}`))),
    opcoesPincel);
  btnConta.onclick = () => escolherFerramenta("conta-gotas");
  function atualizarFerramentas() {
    for (const [k, b] of Object.entries(botoesFerr)) b.classList.toggle("ativo", k === ferramenta || (ferramenta === "conta-gotas" && k === "pintar"));
    const pincel = ["apagar", "pintar", "original", "conta-gotas"].includes(ferramenta);
    camada.classList.toggle("modo-desenho", ferramenta !== "mover");
    camada.classList.toggle("modo-pincel", pincel);
    opcoesPincel.hidden = !pincel;
    corInput.hidden = btnConta.hidden = !(ferramenta === "pintar" || ferramenta === "conta-gotas");
    btnLimparRet.textContent = retoques.length ? `tirar retoques (${retoques.length})` : "tirar retoques";
    dica.textContent = ferramenta === "conta-gotas" ? "Toque no ponto da página que tem a cor que você quer." : FERRAMENTAS[ferramenta][2];
  }
  function escolherFerramenta(f) {
    ferramenta = f;
    if (verOriginal && f !== "mover") { verOriginal = false; btnVer.textContent = "👁 Original"; camada.hidden = false; redesenhar(); }
    atualizarFerramentas();
  }

  // novo balão: no balão tocado (o site acha o formato e as letras) ou na área arrastada
  function criarNoToque(x, y) {
    const px = P(x, W), py = P(y, H);
    const ja = baloes.findIndex((b) => [caixaPct(b), { x: b.x, y: b.y, w: b.w, h: b.h }].some((k) => px >= k.x && px <= k.x + k.w && py >= k.y && py <= k.y + k.h));
    if (ja >= 0) {
      selecionar(ja); focarItem(ja);
      return aviso(`Esse lugar já tem tradução (balão ${ja + 1}). Para marcar outro texto aqui, arraste o dedo por cima dele.`);
    }
    const ctx = ctxDoOriginal();
    const r = balaoNoToque(ctx, W, H, x, y);
    if (r?.texto) return criarBalao(r.texto, r.area);
    // fora de balão liso (texto sobre o desenho ou no fundo da página): as letras mais perto do toque
    const perto = blocosDeTexto(ctx, W, H, { x: x - 240, y: y - 240, w: 480, h: 480 })
      .map((bl) => ({ bl, d: Math.hypot(Math.max(bl.x - x, 0, x - (bl.x + bl.w)), Math.max(bl.y - y, 0, y - (bl.y + bl.h))) }))
      .filter((o) => o.d <= 40).sort((a, b) => a.d - b.d)[0]?.bl;
    if (perto) return criarBalao(perto, perto);
    if (r) return criarBalao(null, r.area); // balão vazio: o texto vai dentro dele
    aviso("Não achei balão nem texto aqui. Arraste o dedo por cima do texto para marcar a área.", "erro");
  }
  function criarBalao(t, a) {
    let b = { x: P(a.x, W), y: P(a.y, H), w: P(a.w, W), h: P(a.h, H), tipo: "fala", original: "", traducao: "", manual: true };
    if (t) {
      Object.assign(b, { tx: P(t.x, W), ty: P(t.y, H), tw: P(t.w, W), th: P(t.h, H) });
      // ajusta às letras e ao formato do balão, como na tradução automática
      try { b = { ...refinarBaloes(imgOriginal, [...baloes, b]).at(-1), manual: true }; } catch { /* fica a caixa marcada */ }
    } else b.limpeza = "nenhuma"; // balão vazio: nada para apagar
    const pos = inserirEmOrdem(baloes, [b]).indexOf(b);
    baloes.splice(pos, 0, b);
    abertos.clear();
    selecionado = pos; marcar(); desenharCamada(); desenharLista(); agendar(0);
    focarItem(pos, true);
    aviso(t ? "Balão criado: escreva a tradução (ou ✨ IA para traduzir só ele)." : "Balão vazio: escreva o texto que vai nele.");
  }

  let selecaoEl = null;
  camada.addEventListener("pointerdown", (ev) => {
    if (ferramenta === "mover" || verOriginal) return;
    if (ev.target.closest(".balao") || ev.target.closest(".marca-texto")) return; // caixas continuam arrastáveis
    ev.preventDefault();
    const rect = camada.getBoundingClientRect();
    const paraImg = (e) => [Math.max(0, Math.min(W - 1, ((e.clientX - rect.left) / rect.width) * W)), Math.max(0, Math.min(H - 1, ((e.clientY - rect.top) / rect.height) * H))];
    const [x0, y0] = paraImg(ev);
    try { camada.setPointerCapture(ev.pointerId); } catch { /* sem captura */ }
    const fimDoGesto = (mover, soltar) => {
      camada.addEventListener("pointermove", mover);
      const acabar = (e) => {
        camada.removeEventListener("pointermove", mover); camada.removeEventListener("pointerup", acabar); camada.removeEventListener("pointercancel", acabar);
        soltar(e);
      };
      camada.addEventListener("pointerup", acabar); camada.addEventListener("pointercancel", acabar);
    };
    if (ferramenta === "conta-gotas") {
      const d = previa.getContext("2d").getImageData(Math.floor(x0), Math.floor(y0), 1, 1).data;
      corPincel = "#" + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("");
      corInput.value = corPincel;
      escolherFerramenta("pintar");
      return aviso(`Cor escolhida: ${corPincel}`);
    }
    if (ferramenta === "balao") {
      let x1 = x0, y1 = y0, moveu = false;
      fimDoGesto((e) => {
        [x1, y1] = paraImg(e);
        if (!moveu && Math.hypot(((x1 - x0) / W) * rect.width, ((y1 - y0) / H) * rect.height) > 10) moveu = true;
        if (!moveu) return;
        if (!selecaoEl) { selecaoEl = h("div", { class: "selecao" }); camada.append(selecaoEl); }
        Object.assign(selecaoEl.style, { left: P(Math.min(x0, x1), W) + "%", top: P(Math.min(y0, y1), H) + "%", width: P(Math.abs(x1 - x0), W) + "%", height: P(Math.abs(y1 - y0), H) + "%" });
      }, () => {
        selecaoEl?.remove(); selecaoEl = null;
        if (!moveu) return criarNoToque(x0, y0);
        const r = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
        if (r.w < 6 || r.h < 6) return aviso("Área pequena demais: arraste por cima do texto inteiro.", "erro");
        criarBalao(r, r);
      });
      return;
    }
    // pincéis: a pincelada aparece na hora por cima; ao soltar vai para o desenho de verdade
    const pts = [[x0, y0]];
    const rPx = (raioPincel / 100) * W;
    const dpr = window.devicePixelRatio || 1;
    tinta.width = Math.round(rect.width * dpr); tinta.height = Math.round(rect.height * dpr);
    const g = tinta.getContext("2d");
    const esc = (rect.width / W) * dpr;
    g.lineCap = "round"; g.lineJoin = "round"; g.lineWidth = rPx * 2 * esc;
    g.strokeStyle = g.fillStyle = ferramenta === "pintar" ? corPincel : ferramenta === "apagar" ? "rgba(255,90,90,0.55)" : "rgba(90,170,255,0.55)";
    g.beginPath(); g.arc(x0 * esc, y0 * esc, rPx * esc, 0, Math.PI * 2); g.fill();
    fimDoGesto((e) => {
      const [x, y] = paraImg(e);
      const [ax, ay] = pts[pts.length - 1];
      if (Math.hypot(x - ax, y - ay) < Math.max(1, rPx * 0.25)) return;
      g.beginPath(); g.moveTo(ax * esc, ay * esc); g.lineTo(x * esc, y * esc); g.stroke();
      pts.push([x, y]);
    }, () => {
      const novo = { tipo: ferramenta, r: Math.round(raioPincel * 100) / 100, pts: pts.map(([x, y]) => [P(x, W), P(y, H)]) };
      if (ferramenta === "pintar") novo.cor = corPincel;
      retoques.push(novo);
      marcar(); atualizarFerramentas(); agendar(0);
    });
  });

  // ----- estilo do texto (por balão) -----
  const abertos = new Set();
  function resumoEstilo(b) {
    const p = [];
    if (b.rotacao) p.push(`${b.rotacao}°`);
    if (b.curva) p.push("curva");
    if (b.inclinacao) p.push("inclinado");
    if (b.negrito) p.push("negrito");
    if (b.italico) p.push("itálico");
    if (b.alinhamento && b.alinhamento !== "centro") p.push(ALINHAMENTOS[b.alinhamento].toLowerCase());
    if (b.sombra) p.push("sombra");
    return p.length ? h("small", { class: "resumo" }, ` · ${p.join(", ")}`) : "";
  }
  const mudou = (i, redesenharCaixa = false) => {
    if (baloes[i]) baloes[i].manual = true;
    marcar(); agendar();
    if (redesenharCaixa) { const d = camada.children[i]; if (d) posicionar(d, baloes[i]); }
    const it = lista.children[i]?.querySelector("summary");
    if (it) it.replaceChildren("🎨 Estilo do texto", resumoEstilo(baloes[i]));
  };
  // controle deslizante + número, com valor padrão
  function deslizante(b, i, campo, rotulo, min, max, passo, padrao, unidade = "", caixa = false) {
    const r = h("input", { type: "range", min, max, step: passo, value: b[campo] ?? padrao });
    const n = h("input", { type: "number", min, max, step: passo, value: b[campo] ?? padrao, class: "num" });
    const aplicar = (v) => {
      v = Math.max(min, Math.min(max, Number(v)));
      if (!Number.isFinite(v)) return;
      b[campo] = v === padrao ? null : v; r.value = v; n.value = v;
      if (campo === "rotacao") b.giro_ajustado = true;
      mudou(i, caixa);
    };
    r.oninput = () => aplicar(r.value); n.onchange = () => aplicar(n.value);
    const zerar = h("button", { class: "link", type: "button", title: "Voltar ao padrão" }, "↺");
    zerar.onclick = () => aplicar(padrao);
    const lin = h("div", { class: `campo-estilo campo-${campo === "rotacao" ? "giro" : campo}` }, h("span", {}, rotulo), r, n, unidade ? h("small", {}, unidade) : "", zerar);
    lin.valor = (v) => { r.value = v; n.value = v; };
    return lin;
  }
  function painelEstilo(b, i) {
    // alinhamento
    const alin = h("div", { class: "grupo-botoes" }, Object.entries(ALINHAMENTOS).map(([v, t]) => {
      const bt = h("button", { type: "button", class: `btn mini ${(b.alinhamento || "centro") === v ? "ativo" : ""}`, title: t }, { centro: "≡ centro", esquerda: "⇤ esq.", direita: "dir. ⇥" }[v]);
      bt.onclick = () => { b.alinhamento = v === "centro" ? null : v; alin.querySelectorAll("button").forEach((x) => x.classList.toggle("ativo", x === bt)); mudou(i); };
      return bt;
    }));
    const alternar = (campo, rot) => {
      const bt = h("button", { type: "button", class: `btn mini ${b[campo] ? "ativo" : ""}` }, rot);
      bt.onclick = () => { b[campo] = b[campo] ? null : true; bt.classList.toggle("ativo", !!b[campo]); mudou(i); };
      return bt;
    };
    const giro = deslizante(b, i, "rotacao", "Girar", -180, 180, 1, 0, "°", true);
    const passos = h("div", { class: "grupo-botoes" },
      ...[-15, -5, 5, 15].map((d) => h("button", { type: "button", class: "btn mini", onclick: () => { const v = Math.max(-180, Math.min(180, (b.rotacao || 0) + d)); b.rotacao = v || null; b.giro_ajustado = true; giro.valor(v); mudou(i, true); } }, `${d > 0 ? "+" : ""}${d}°`)),
      h("button", { type: "button", class: "btn mini", title: "Mede a inclinação do texto original", onclick: () => {
        if (!b.original && !b.tw) return aviso("Esse balão não tem texto original para medir.");
        const r = estimarRotacao(ctxDoOriginal(), W, H, { x: ((b.tx ?? b.x) / 100) * W, y: ((b.ty ?? b.y) / 100) * H, w: ((b.tw || b.w) / 100) * W, h: ((b.th || b.h) / 100) * H });
        if (!r) return aviso("Não consegui medir a inclinação desse texto.");
        const v = Math.abs(r.angulo) < 2 ? 0 : r.angulo;
        b.rotacao = v || null; b.giro_ajustado = true; giro.valor(v); mudou(i, true);
        aviso(v ? `Texto original inclinado ${v}°.` : "O texto original está reto.");
      } }, "📐 medir"));
    // cores
    const corAuto = h("input", { type: "checkbox", checked: !b.cor_texto });
    const cor = h("input", { type: "color", value: b.cor_texto || "#111111", disabled: !b.cor_texto });
    corAuto.onchange = () => { cor.disabled = corAuto.checked; b.cor_texto = corAuto.checked ? null : cor.value; mudou(i); };
    cor.oninput = () => { b.cor_texto = cor.value; mudou(i); };
    const contorno = h("select", {}, Object.entries(CONTORNOS).map(([v, t]) => h("option", { value: v, selected: (b.contorno || "auto") === v }, t)));
    contorno.onchange = () => { b.contorno = contorno.value === "auto" ? null : contorno.value; mudou(i); };
    const corC = h("input", { type: "color", value: b.cor_contorno || "#ffffff", title: "Cor do contorno" });
    const corCAuto = h("input", { type: "checkbox", checked: !b.cor_contorno });
    corCAuto.onchange = () => { corC.disabled = corCAuto.checked; b.cor_contorno = corCAuto.checked ? null : corC.value; mudou(i); };
    corC.disabled = !b.cor_contorno;
    corC.oninput = () => { b.cor_contorno = corC.value; mudou(i); };
    const sombra = alternar("sombra", "sombra");
    // copiar estilo
    const copiar = h("button", { type: "button", class: "link" }, `copiar estilo para os outros "${b.tipo || "fala"}"`);
    copiar.onclick = () => {
      const alvo = baloes.filter((x, j) => j !== i && (x.tipo || "fala") === (b.tipo || "fala"));
      if (!alvo.length) return aviso("Não há outros balões desse tipo nesta página.");
      for (const x of alvo) for (const k of CAMPOS_ESTILO) if (k !== "rotacao" && k !== "escala") x[k] = b[k] ?? null;
      marcar(); desenharLista(); agendar(0);
      aviso(`Estilo copiado para ${alvo.length} balão(ões).`);
    };
    const limpar = h("button", { type: "button", class: "link perigo" }, "limpar estilo");
    limpar.onclick = () => {
      for (const k of CAMPOS_ESTILO) if (k !== "fonte" && k !== "escala") delete b[k];
      marcar(); desenharCamada(); desenharLista(); agendar(0);
    };
    return [
      h("div", { class: "linha-estilo" }, alin, h("div", { class: "grupo-botoes" }, alternar("negrito", "B"), alternar("italico", "I"), sombra)),
      giro, passos,
      deslizante(b, i, "inclinacao", "Inclinar", -30, 30, 1, 0, "°"),
      deslizante(b, i, "curva", "Curva", -100, 100, 5, 0),
      deslizante(b, i, "entrelinha", "Entrelinha", 0.8, 2.2, 0.05, 1.12),
      deslizante(b, i, "espacamento", "Espaço letras", -0.1, 0.5, 0.01, 0),
      h("div", { class: "linha-estilo" }, h("label", { class: "check" }, corAuto, "cor automática"), cor),
      h("div", { class: "linha-estilo" }, contorno, h("label", { class: "check" }, corCAuto, "auto"), corC),
      deslizante(b, i, "espessura", "Grossura", 0, 3, 0.1, 1),
      h("div", { class: "linha-estilo" }, copiar, limpar),
    ];
  }

  function removerBalao(i) {
    descartarRemendo(baloes[i]);
    baloes.splice(i, 1); selecionado = null; abertos.clear(); marcar(); desenharCamada(); desenharLista(); agendar(0);
  }
  function duplicarBalao(i) {
    const c = JSON.parse(JSON.stringify(baloes[i]));
    delete c.repintura;
    Object.assign(c, { x: Math.min(100 - c.w, c.x + 2), y: Math.min(100 - c.h, c.y + 2), limpeza: "nenhuma", original: "", livre: true, manual: true });
    baloes.splice(i + 1, 0, c);
    abertos.clear();
    selecionado = i + 1; marcar(); desenharCamada(); desenharLista(); agendar(0);
  }

  // IA só neste balão: lê o recorte em volta dele e traduz
  async function traduzirSoEste(i, btn) {
    const b = baloes[i];
    if (!b) return;
    const c = caixaPct(b);
    const caixa = { x: (c.x / 100) * W, y: (c.y / 100) * H, w: (c.w / 100) * W, h: (c.h / 100) * H };
    const fim = botaoCarregando(btn, "lendo…");
    try {
      const r = await traduzirRecorte(pagina, modelo.value, imgOriginal, caixa, baloes.filter((x) => x !== b), { manual: true });
      if (r.ignorar) aviso(`A IA acha que esse texto não precisa de tradução (${r.motivo || "sem motivo"}). Se precisar, escreva você mesmo.`, "erro");
      else if (!String(b.traducao || "").trim() || b.traducao === r.traducao || confirm(`Trocar a tradução atual por:\n“${r.traducao}”?`)) {
        b.original = r.original || b.original; b.traducao = r.traducao; if (r.tipo) b.tipo = r.tipo; b.manual = true;
        marcar(); desenharLista(); agendar(0);
        aviso("Balão traduzido pela IA. Confira e salve.");
      }
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  }

  // atalhos: Ctrl+Z / Ctrl+Y, Delete, setas movem (Shift = mais), [ ] giram
  const teclas = (ev) => {
    if (!document.body.contains(palco)) return document.removeEventListener("keydown", teclas);
    const emCampo = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "");
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === "z" && !emCampo) { ev.preventDefault(); return ev.shiftKey ? refazer() : desfazer(); }
    if (mod && ev.key.toLowerCase() === "y" && !emCampo) { ev.preventDefault(); return refazer(); }
    if (emCampo || selecionado == null || !baloes[selecionado]) return;
    const b = baloes[selecionado], passo = ev.shiftKey ? 2 : 0.3;
    const mover = { ArrowLeft: [-passo, 0], ArrowRight: [passo, 0], ArrowUp: [0, -passo], ArrowDown: [0, passo] }[ev.key];
    if (mover) {
      ev.preventDefault();
      b.x = Math.max(0, Math.min(100 - b.w, b.x + mover[0])); b.y = Math.max(0, Math.min(100 - b.h, b.y + mover[1])); b.livre = true; b.manual = true;
      posicionar(camada.children[selecionado], b); marcar(); agendar(200);
    } else if (ev.key === "[" || ev.key === "]") {
      ev.preventDefault();
      b.rotacao = Math.max(-180, Math.min(180, (b.rotacao || 0) + (ev.key === "]" ? 1 : -1) * (ev.shiftKey ? 15 : 1))) || null;
      b.giro_ajustado = true; b.manual = true;
      posicionar(camada.children[selecionado], b); lista.children[selecionado]?.querySelector(".campo-giro")?.valor(b.rotacao || 0); marcar(); agendar(200);
    } else if (ev.key === "Delete") { ev.preventDefault(); removerBalao(selecionado); }
  };
  document.addEventListener("keydown", teclas);

  // ----- lista de balões -----
  function desenharLista() {
    if (!baloes.length) {
      lista.replaceChildren(h("div", { class: "vazio" },
        pagina.status === "erro" ? h("p", {}, `Erro: ${pagina.erro}`) : null,
        h("p", {}, "Ainda sem tradução."),
        h("p", {}, "Toque em “✨ Traduzir com IA”, ou faça à mão: escolha “＋ Balão” em cima da imagem e toque no balão que quer traduzir.")));
      return;
    }
    lista.replaceChildren(...baloes.map((b, i) => {
      const area = h("textarea", { rows: 2, placeholder: "Escreva a tradução aqui" }, b.traducao);
      area.oninput = () => { b.traducao = area.value; b.manual = true; marcar(); agendar(); };
      const orig = h("input", { class: "orig-campo", value: b.original || "", placeholder: "texto original (opcional)", title: "Texto original (ajuda a revisão e o glossário)" });
      orig.oninput = () => { b.original = orig.value; b.manual = true; marcar(); };
      const tipo = h("select", {}, TIPOS_BALAO.map((t) => h("option", { value: t, selected: (b.tipo || "fala") === t }, t)));
      tipo.onchange = () => { b.tipo = tipo.value; b.manual = true; marcar(); agendar(0); };
      const limpeza = h("select", {}, Object.entries(MODOS_LIMPEZA).map(([v, t]) => h("option", { value: v, selected: modoLimpeza(b) === v }, t)));
      limpeza.onchange = () => { b.limpeza = limpeza.value; b.manual = true; marcar(); agendar(0); };
      const fonte = seletorFonte(b.fonte || "", `Fonte padrão (${fonteDoBalao({ ...b, fonte: null }, obra.fonte).replace("TDO ", "")})`);
      fonte.aoMudar(() => { b.fonte = fonte.valor() || null; b.manual = true; marcar(); agendar(0); });
      const escala = h("input", { type: "range", min: 0.5, max: 1.8, step: 0.05, value: b.escala || 1 });
      escala.oninput = () => { b.escala = Number(escala.value); b.manual = true; marcar(); agendar(); };
      const del = h("button", { class: "link perigo", type: "button", title: "Remover (Delete)" }, "remover");
      del.onclick = () => removerBalao(i);
      const dup = h("button", { class: "link", type: "button", title: "Duplicar" }, "duplicar");
      dup.onclick = (ev) => { ev.stopPropagation(); duplicarBalao(i); };
      const ia = h("button", { class: "link", type: "button", title: "A IA lê e traduz só este balão" }, "✨ IA");
      ia.onclick = (ev) => { ev.stopPropagation(); traduzirSoEste(i, ia); };
      const estiloAberto = abertos.has(i);
      const det = h("details", { class: "estilo", open: estiloAberto }, h("summary", {}, "🎨 Estilo do texto", resumoEstilo(b)), ...painelEstilo(b, i));
      det.ontoggle = () => (det.open ? abertos.add(i) : abertos.delete(i));
      return h("div", { class: `item ${selecionado === i ? "sel" : ""}`, onclick: () => selecionar(i) },
        h("div", { class: "item-topo" }, h("b", {}, i + 1), tipo, b.manual ? h("small", { class: "mao", title: "Feito ou ajustado à mão: a IA não passa por cima" }, "✍️") : null, ia, dup, del),
        orig,
        area,
        h("div", { class: "item-opcoes" }, limpeza, h("label", { class: "check" }, "tamanho", escala)),
        fonte,
        det,
        h("small", { class: "aviso-item" }));
    }));
    marcarProblemas();
  }

  function mostrarRevisao(rev) {
    if (!rev) { caixaRevisao.replaceChildren(); etiqueta.className = `etiqueta st-${pagina.status}`; etiqueta.textContent = STATUS[pagina.status] || pagina.status; return; }
    const itens = (l) => l.map((p) => h("li", {}, p.balao != null ? `Balão ${p.balao + 1}: ` : "", p.descricao || p.tipo));
    caixaRevisao.replaceChildren(...[
      h("p", { class: rev.pendentes?.length ? "alerta" : "estado ok" },
        rev.pendentes?.length ? `⚠ Revisão: ${rev.pendentes.length} ponto(s) para conferir` : "✔ Revisão: tudo certo", rev.nota ? ` · nota ${rev.nota}/10` : ""),
      rev.pendentes?.length ? h("ul", {}, itens(rev.pendentes)) : null,
      rev.corrigidos?.length ? h("details", {}, h("summary", {}, `${rev.corrigidos.length} correção(ões) automática(s)`), h("ul", {}, itens(rev.corrigidos))) : null].filter(Boolean));
    etiqueta.className = `etiqueta st-${pagina.status}`;
    etiqueta.textContent = STATUS[pagina.status] || pagina.status;
  }

  // ----- ações -----
  const modelo = seletorModelo(pagina.modelo || config.modelo);
  const btnIA = h("button", { class: "btn primario" }, "✨ Traduzir com IA");
  btnIA.onclick = async () => {
    const manuais = baloes.filter((b) => b.manual);
    if (baloes.length > manuais.length && !confirm(manuais.length
      ? `Traduzir a página de novo com a IA? Os ${manuais.length} balão(ões) feitos ou ajustados à mão ficam como estão.`
      : "Substituir a tradução atual por uma nova?")) return;
    const fim = botaoCarregando(btnIA, "Traduzindo… (pode levar ~30 s)");
    try {
      const passo = (t) => (btnIA.textContent = `✨ ${t}…`);
      // com balões feitos à mão, a tradução nova só vai para o banco quando você salvar (nada se perde)
      const r = await traduzirComIA(pagina, obra, modelo.value, imgOriginal, passo, { gravar: !manuais.length });
      const novos = juntarComManuais(manuais, semRepetidos(refinarBaloes(imgOriginal, (r.baloes || []).filter((b) => querTraduzir(b, obra)))));
      // texto que a IA esqueceu (ou pôs fora do lugar): o site acha e pede a tradução só daquele pedaço
      const extra = await completarEsquecidos(pagina, obra, modelo.value, imgOriginal, novos, { ignorados, aoPasso: passo });
      baloes = extra.lista;
      ignorados = [...ignorados, ...extra.ignorados].slice(-80);
      abertos.clear(); selecionado = null;
      pagina.status = "traduzida";
      marcar(); desenharCamada(); desenharLista(); await redesenhar();
      const achou = [extra.novos.length ? `${extra.novos.length} que a IA tinha esquecido` : "", extra.movidos ? `${extra.movidos} que estava(m) fora do lugar` : ""].filter(Boolean).join(" e ");
      aviso(`${baloes.length} texto(s) traduzido(s) com ${r.modelo}${achou ? ` (o site achou ${achou})` : ""}. Confira e salve.`);
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  async function salvar() {
    const manual = !!pagina.manual || baloes.some((b) => b.manual) || retoques.length > 0;
    const r = await salvarImagemTraduzida({ ...pagina, baloes, retoques, ignorados, manual, maiusculas: maiusculas.checked }, obra, { img: imgOriginal, status: "salva", revisao: null });
    Object.assign(pagina, { baloes, retoques, ignorados, manual, status: "salva", revisao: null });
    alterado = false; btnSalvar.classList.remove("pulsar");
    sincronizarCostura(pagina, baloes, obra, imgOriginal).catch((e) => aviso(`Página vizinha: ${e.message}`, "erro"));
    mostrarRevisao(null);
    return r;
  }
  btnSalvar.onclick = async () => {
    const fim = botaoCarregando(btnSalvar, "Salvando…");
    try {
      const r = await salvar();
      const probs = problemasLocais(r.relatorio, baloes, obra);
      aviso(probs.length ? `Salvo, mas ${probs.length} ponto(s) para conferir — veja os balões em vermelho.` : "Página salva!", probs.length ? "erro" : "");
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  const btnRevisar = h("button", { class: "btn" }, "🔍 Revisar");
  btnRevisar.onclick = async () => {
    if (!baloes.length) return aviso("Traduza a página primeiro.");
    const fim = botaoCarregando(btnRevisar, "Revisando…");
    try {
      if (alterado || !pagina.traduzida_path) await salvar();
      const r = await revisarPagina(pagina, obra, modelo.value, (passo) => (btnRevisar.textContent = `🔍 ${passo}…`));
      baloes = pagina.baloes.map((b) => ({ ...b }));
      ignorados = (pagina.ignorados || []).map((t) => ({ ...t }));
      alterado = false; btnSalvar.classList.remove("pulsar");
      abertos.clear();
      desenharCamada(); desenharLista(); await redesenhar();
      mostrarRevisao(r.revisao);
      aviso(r.status === "revisada" ? "Revisão: tudo certo!" : "Revisão feita — confira os pontos marcados.", r.status === "revisada" ? "" : "erro");
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  // redesenha a arte embaixo do texto com a IA de imagem (todos os textos sobre desenho; ou o balão selecionado)
  const btnArte = h("button", { class: "btn", title: "A IA de imagem redesenha o desenho embaixo do texto original" }, "🎨 Redesenhar arte");
  btnArte.onclick = async () => {
    if (!baloes.length) return aviso("Traduza a página primeiro.");
    const forcar = selecionado != null ? [selecionado] : [];
    const fim = botaoCarregando(btnArte, "Redesenhando…");
    try {
      const falhas = await repintarArte(pagina, obra, modelo.value, baloes, imgOriginal, { forcar, aoPasso: (t) => (btnArte.textContent = `🎨 ${t}…`) });
      marcar(); await redesenhar();
      const feitos = baloes.filter((b) => b.repintura).length;
      if (falhas.length) aviso(falhas[0].descricao, "erro");
      else aviso(feitos ? "Arte redesenhada. Confira e salve." : "Nenhum texto sobre o desenho nesta página. Para forçar, selecione o balão e toque de novo.");
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  const btnVer = h("button", { class: "btn" }, "👁 Original");
  btnVer.onclick = () => {
    verOriginal = !verOriginal;
    if (verOriginal && ferramenta !== "mover") { ferramenta = "mover"; atualizarFerramentas(); }
    btnVer.textContent = verOriginal ? "✏️ Tradução" : "👁 Original";
    camada.hidden = verOriginal;
    redesenhar();
  };

  const btnBaixar = h("button", { class: "btn" }, "⬇ Baixar");
  btnBaixar.onclick = async () => {
    const c = await renderizarPagina(pagina, imgOriginal, baloes, obra, maiusculas.checked, await vizinhasEditor(), retoques);
    const url = URL.createObjectURL(await canvasParaBlob(c));
    const a = h("a", { href: url, download: `${obra.titulo}-cap${Number(cap.numero)}-p${pagina.ordem}.jpg` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  maiusculas.onchange = () => agendar(0);
  const sair = (destino) => () => { if (!alterado || confirm("Há alterações não salvas. Sair mesmo assim?")) location.hash = destino; };

  tela(
    h("p", { class: "trilha" }, h("a", { href: "#/obras" }, "Obras"), " › ", h("a", { href: `#/obra/${obra.id}` }, obra.titulo), " › ", h("a", { href: `#/capitulo/${cap.id}` }, `Cap. ${Number(cap.numero)}`), " › ", `Página ${pagina.ordem}`),
    h("div", { class: "editor" },
      h("div", { class: "editor-palco" },
        h("div", { class: "linha nav-pag" },
          h("button", { class: "btn", disabled: !ant, onclick: ant && sair(`#/pagina/${ant?.id}`) }, "‹ Anterior"),
          h("span", {}, `${idx + 1} / ${vizinhas.length}`, " ", etiqueta),
          h("button", { class: "btn", disabled: !prox, onclick: prox && sair(`#/pagina/${prox?.id}`) }, "Próxima ›")),
        barraFerr,
        dica,
        palco,
        infoMarcas),
      h("aside", { class: "editor-lado cartao" },
        h("label", {}, "Modelo de IA", modelo),
        h("div", { class: "linha" }, btnIA, btnDesfazer, btnRefazer),
        h("label", { class: "check" }, maiusculas, "Texto em MAIÚSCULAS"),
        caixaRevisao,
        lista,
        h("div", { class: "linha fixo" }, btnSalvar, btnRevisar, btnArte, btnVer, btnBaixar)),
    ),
  );
  atualizarFerramentas();
  desenharCamada();
  desenharLista();
  mostrarRevisao(pagina.revisao);
  atualizarHistorico();
  await redesenhar();
}

// ---------- tradução em lote ----------
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// Traduz e salva páginas (2 por vez). Para tudo se a chave for inválida ou o crédito acabar.
const ERRO_FATAL = /OpenAI \(401\)|quota|billing|Conecte sua conta|limite de uso do seu plano|expirou/i;

// Traduz e salva páginas (2 por vez). Para tudo se a conta/chave falhar ou o limite acabar.
// Páginas ligadas por balão cortado: procura em todo o capítulo (tiras de webtoon) e devolve as
// unidades de trabalho — página sozinha ou grupo de páginas que vão juntas para a IA.
async function unidadesDeTrabalho(paginas, aoPasso) {
  const ids = new Set(paginas.map((p) => p.id));
  const capId = paginas[0]?.capitulo_id;
  const todas = capId ? checar(await sb.from("tr_paginas").select("*").eq("capitulo_id", capId).order("ordem")) : [];
  const sozinhas = () => paginas.map((p) => [p]);
  if (todas.length < 2) return sozinhas();
  // só tiras (página bem mais alta que larga) podem ter balão cortado entre imagens
  let primeira;
  try { primeira = await carregarImagem(todas[0].original_path); } catch { return sozinhas(); }
  const alta = primeira.naturalHeight / primeira.naturalWidth >= 1.4;
  if (!alta) { URL.revokeObjectURL(primeira.src); return sozinhas(); }
  const ligadas = new Set(); // índice i = página i ligada com a i+1
  let anterior = primeira;
  for (let i = 0; i < todas.length - 1; i++) {
    aoPasso?.(`procurando balões cortados ${i + 1}/${todas.length - 1}`);
    let prox;
    try { prox = await carregarImagem(todas[i + 1].original_path); } catch { prox = null; }
    if (anterior && prox && corteEntre(anterior, prox)) ligadas.add(i);
    if (anterior) URL.revokeObjectURL(anterior.src);
    anterior = prox;
  }
  if (anterior) URL.revokeObjectURL(anterior.src);
  const unidades = [];
  let grupo = [];
  todas.forEach((p, i) => {
    grupo.push(p);
    if (!ligadas.has(i)) { if (grupo.some((g) => ids.has(g.id))) unidades.push(grupo.map((g) => paginas.find((x) => x.id === g.id) || g)); grupo = []; }
  });
  return unidades;
}

// Grupo de páginas com balão cortado: a IA lê as páginas juntas (como uma tira), e cada página
// fica com a sua parte dos balões.
async function traduzirGrupo(pags, obra, modelo, aoPasso) {
  const imgs = [];
  try {
    for (const p of pags) imgs.push(await carregarImagem(p.original_path));
    const tira = empilhar(imgs);
    const r = await traduzirComIA(pags[0], obra, modelo, tira.canvas, aoPasso, { gravar: false, sempreTrechos: true });
    let todos = semRepetidos(refinarBaloes(tira.canvas, (r.baloes || []).filter((b) => querTraduzir(b, obra))));
    // texto esquecido pela IA (ou fora do lugar), procurado na tira inteira (balão cortado aparece inteiro aqui)
    const extra = await completarEsquecidos(pags[0], obra, modelo, tira.canvas, todos, { aoPasso });
    todos = extra.lista;
    const porPagina = dividirBaloes(todos, tira);
    for (let k = 0; k < pags.length; k++) {
      const p = pags[k];
      // o que foi feito à mão nesta página fica
      const baloes = juntarComManuais((p.baloes || []).filter((b) => b.manual), porPagina[k]);
      let falhas = [];
      try { falhas = await repintarArte({ ...p, baloes }, obra, modelo, baloes, imgs[k], { aoPasso }); }
      catch (e) { falhas = [{ tipo: "repintura", descricao: e.message }]; }
      p.modelo = r.modelo;
      await salvarConferindo(p, obra, modelo, imgs[k], baloes, { falhas, aoPasso, vizinhas: { cima: imgs[k - 1] || null, baixo: imgs[k + 1] || null } });
    }
    return r;
  } finally { imgs.forEach((im) => URL.revokeObjectURL(im.src)); }
}

// Erros que não valem repetir na hora (a conta ou o limite acabou): param o lote.
// Os outros (resposta fora do formato, rede, servidor ocupado) repetem sozinhos.
const ERRO_DE_LIMITE = /OpenAI \(429\)|rate limit|too many requests/i;
async function traduzirLote(paginas, obra, modelo, aoProgresso, { revisar = false, refazer = false, corrigir = true, tarefa = null } = {}) {
  const unidades = await unidadesDeTrabalho(paginas, (t) => tarefa?.mostrar(t));
  const total = unidades.reduce((n, u) => n + u.length, 0);
  const juntas = unidades.filter((u) => u.length > 1).length;
  if (juntas) aviso(`${juntas} balão(ões) cortado(s) entre páginas: essas páginas vão juntas para a IA.`);
  let feitas = 0, erros = 0, parado = null;
  const falharam = [];
  // revisão completa (opção) ou só nas páginas em que o site viu problema (correção automática)
  const revisarSePreciso = async (p, passo) => {
    if (!revisar && !(corrigir && p.status === "atencao")) return;
    await revisarPagina(p, obra, modelo, (t) => passo(`revisando: ${t}`));
  };
  const fazer = async (u) => {
    if (u.length > 1) {
      const passo = (t) => tarefa?.mostrar(`páginas ${u[0].ordem}–${u[u.length - 1].ordem} juntas: ${t}`);
      await traduzirGrupo(u, obra, modelo, passo);
      for (const p of u) await revisarSePreciso(p, passo);
    } else {
      const p = u[0], passo = (t) => tarefa?.mostrar(`página ${p.ordem}: ${t}`);
      const jaTraduzida = !refazer && p.status === "traduzida" && !!p.baloes?.length;
      Object.assign(p, { baloes: (await traduzirESalvar(p, obra, modelo, passo, { jaTraduzida })).baloes });
      await revisarSePreciso(p, passo);
    }
  };
  const tentar = async (u, vezes) => {
    for (let tentativa = 0; tentativa < vezes; tentativa++) {
      try { await fazer(u); return true; }
      catch (e) {
        const msg = e.message || "";
        if (ERRO_FATAL.test(msg)) { parado = msg; return false; }
        if (tentativa < vezes - 1) { await espera((ERRO_DE_LIMITE.test(msg) ? 20000 : 5000) * (tentativa + 1)); continue; }
        console.warn("página não traduzida:", msg);
      }
    }
    return false;
  };
  const trabalhador = async () => {
    while (unidades.length && !parado && !tarefa?.parar) {
      const u = unidades.shift();
      if (!(await tentar(u, 3))) { erros += u.length; if (!parado) falharam.push(u); }
      feitas += u.length;
      aoProgresso?.(feitas, total, erros);
    }
  };
  await Promise.all([trabalhador(), trabalhador()]);
  // no fim, com calma, mais uma chance para as que falharam (servidor ocupado, resposta ruim da IA)
  if (falharam.length && !parado && !tarefa?.parar) {
    tarefa?.mostrar(`tentando de novo ${falharam.reduce((n, u) => n + u.length, 0)} página(s) que falharam…`);
    await espera(15000);
    for (const u of falharam) {
      if (parado || tarefa?.parar) break;
      if (await tentar(u, 2)) { erros -= u.length; aoProgresso?.(feitas, total, erros); }
    }
  }
  return { feitas, erros, parado, parou: !!tarefa?.parar };
}

async function revisarLote(paginas, obra, modelo, aoProgresso, { tarefa = null } = {}) {
  const tarefas = [...paginas];
  let feitas = 0, erros = 0, parado = null;
  const trabalhador = async () => {
    while (tarefas.length && !parado && !tarefa?.parar) {
      const p = tarefas.shift();
      for (let tentativa = 0; tentativa < 3; tentativa++) {
        try {
          if (!p.baloes?.length) { p.status === "traduzida" || erros++; break; }
          await revisarPagina(p, obra, modelo, (passo) => tarefa?.mostrar(`página ${p.ordem}: ${passo}…`));
          break;
        } catch (e) {
          const msg = e.message || "";
          if (ERRO_FATAL.test(msg)) { parado = msg; erros++; break; }
          if (tentativa < 2) { await espera((ERRO_DE_LIMITE.test(msg) ? 20000 : 5000) * (tentativa + 1)); continue; }
          erros++; break;
        }
      }
      feitas++;
      aoProgresso?.(feitas, paginas.length, erros);
    }
  };
  await Promise.all([trabalhador(), trabalhador()]);
  return { feitas, erros, parado, parou: !!tarefa?.parar };
}

function barraProgresso() {
  const el = h("div", { class: "progresso" }, h("span", { class: "barra" }, h("i", {})), h("small", {}));
  el.definir = (frac, texto) => { $("i", el).style.width = `${Math.min(100, frac * 100)}%`; $("small", el).textContent = texto; };
  return el;
}

// modo: "traduzir" (páginas ainda não prontas) ou "revisar" (páginas prontas que não foram revisadas)
function painelTraduzirObra(obra, modo = "traduzir") {
  const modelo = seletorModelo(config.modelo);
  const extra = h("input", { type: "checkbox" });
  const corrigir = h("input", { type: "checkbox", checked: true });
  const enviarBM = h("input", { type: "checkbox", checked: !!obra.bettermanga_serie });
  const btn = h("button", { class: "btn primario" }, "Colocar na fila");
  btn.onclick = async () => {
    const fim = botaoCarregando(btn, "Separando capítulos…");
    try {
      const caps = checar(await sb.from("tr_capitulos").select("id, numero, paginas:tr_paginas(status)").eq("obra_id", obra.id).order("numero"));
      const escolhidos = caps.filter((c) => modo === "traduzir"
        ? c.paginas.some((p) => !PRONTAS.includes(p.status))
        : c.paginas.some((p) => ["salva", "atencao", "traduzida"].includes(p.status) || (extra.checked && p.status === "revisada")));
      if (!escolhidos.length) { aviso(modo === "traduzir" ? "Nada pendente para traduzir." : "Nada para revisar."); fim(); return; }
      for (const c of escolhidos) {
        adicionarFila(modo === "traduzir"
          ? { tipo: "traduzir", capId: c.id, obraId: obra.id, titulo: `${obra.titulo} — Cap. ${Number(c.numero)}`, modelo: modelo.value, revisar: extra.checked, corrigir: corrigir.checked, enviarBM: enviarBM.checked && !!obra.bettermanga_serie }
          : { tipo: "revisar", capId: c.id, obraId: obra.id, titulo: `${obra.titulo} — Cap. ${Number(c.numero)}`, modelo: modelo.value, incluirRevisadas: extra.checked });
      }
      aviso(`${escolhidos.length} capítulo(s) na fila, em ordem. Acompanhe pela barra embaixo (☰ mostra a fila).`);
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };
  return h("section", { class: "cartao form" },
    h("h2", {}, modo === "traduzir" ? "Traduzir todos os capítulos" : "Revisar a obra inteira"),
    h("p", { class: "sub" }, modo === "traduzir"
      ? "Cada capítulo com página pendente entra na fila e é traduzido um depois do outro, em ordem. A tela do celular fica acesa; pode navegar pelo site, mas não feche a aba."
      : "Cada capítulo entra na fila. A IA compara cada página original com a traduzida, corrige o que achar e marca com ⚠ o que precisar da sua olhada."),
    h("label", {}, "Modelo", modelo),
    h("label", { class: "check" }, extra, modo === "traduzir" ? "revisar cada página depois de traduzir (mais lento, gasta o dobro)" : "revisar de novo as já revisadas"),
    modo === "traduzir" ? h("label", { class: "check" }, corrigir, "corrigir sozinho as páginas com ⚠ (a IA revisa só as que tiverem problema)") : null,
    modo === "traduzir" && obra.bettermanga_serie ? h("label", { class: "check" }, enviarBM, "enviar cada capítulo ao Better Mangá quando terminar (a obra já está lá: vai só o capítulo)") : null,
    btn);
}

// ---------- importar capítulos (CBZ/ZIP) ----------
function importadorCapitulos(obra, capsExistentes) {
  const existentes = new Set(capsExistentes.map((c) => Number(c.numero)));
  const entrada = h("input", { type: "file", multiple: true, accept: ".cbz,.zip,application/zip,application/x-cbz,image/*" });
  const info = h("small", {}, "Pode escolher vários arquivos de uma vez (um CBZ por capítulo, ou um ZIP com vários capítulos dentro).");
  const lista = h("div", { class: "lista-import" });
  const traduzir = h("input", { type: "checkbox" });
  const modelo = seletorModelo(config.modelo);
  const btn = h("button", { class: "btn primario", type: "button", hidden: true }, "Importar");
  const prog = barraProgresso();
  prog.hidden = true;
  let caps = [];

  const atualizarBotao = () => {
    const n = caps.filter((c) => c.marcado).length;
    btn.textContent = `Importar ${n} capítulo(s)`;
    btn.disabled = !n;
  };

  entrada.onchange = async () => {
    if (!entrada.files.length) return;
    lista.replaceChildren(h("p", { class: "vazio" }, "Lendo arquivos…"));
    try {
      caps = await analisarArquivos(entrada.files, (i, t, nome) => lista.replaceChildren(h("p", { class: "vazio" }, `Lendo ${i}/${t}: ${nome}`)));
    } catch (e) { lista.replaceChildren(h("p", { class: "vazio" }, "Erro: " + e.message)); return; }
    if (!caps.length) { lista.replaceChildren(h("p", { class: "vazio" }, "Nenhuma imagem encontrada nesses arquivos.")); return; }
    let prox = Math.max(0, ...existentes, ...caps.map((c) => c.numero || 0)) + 1;
    caps.sort((a, b) => (a.numero ?? 1e9) - (b.numero ?? 1e9));
    for (const c of caps) {
      if (c.numero == null) c.numero = prox++;
      c.marcado = !existentes.has(Number(c.numero));
    }
    lista.replaceChildren(...caps.map((c) => {
      const chk = h("input", { type: "checkbox", checked: c.marcado });
      chk.onchange = () => { c.marcado = chk.checked; atualizarBotao(); };
      const num = h("input", { type: "number", step: "0.1", value: c.numero, class: "num-cap" });
      const aviso2 = h("small", { class: "aviso-existe" }, existentes.has(Number(c.numero)) ? "já existe" : "");
      num.oninput = () => { c.numero = Number(num.value); aviso2.textContent = existentes.has(c.numero) ? "já existe" : ""; };
      return h("div", { class: "item-import" }, chk, h("span", {}, "Cap."), num,
        h("span", { class: "nome-import" }, c.titulo || c.nome, h("small", {}, `${c.paginas.length} páginas`)), aviso2);
    }));
    btn.hidden = false;
    atualizarBotao();
  };

  btn.onclick = async () => {
    const escolhidos = caps.filter((c) => c.marcado);
    const repetidos = escolhidos.filter((c) => existentes.has(Number(c.numero)));
    if (repetidos.length) return aviso(`Capítulo ${repetidos.map((c) => c.numero).join(", ")} já existe. Mude o número ou desmarque.`, "erro");
    btn.disabled = true; entrada.disabled = true; prog.hidden = false;
    const totalPaginas = escolhidos.reduce((n, c) => n + c.paginas.length, 0);
    let enviadas = 0, erros = 0;
    const criados = [];
    for (const c of escolhidos) {
      try {
        const cap = checar(await sb.from("tr_capitulos").insert({ obra_id: obra.id, numero: Number(c.numero), titulo: c.titulo || null }).select().single());
        const linhas = new Array(c.paginas.length);
        const fila = c.paginas.map((pg, i) => ({ pg, i }));
        const enviar = async () => {
          while (fila.length) {
            const { pg, i } = fila.shift();
            const bruto = await pg.obter();
            const { blob, ext, tipo } = await prepararImagem(bruto, pg.nome);
            const path = `${usuario.id}/${obra.id}/${cap.id}/${String(i + 1).padStart(3, "0")}-${Date.now().toString(36)}.${ext}`;
            checar(await sb.storage.from(BUCKET).upload(path, blob, { contentType: tipo }));
            linhas[i] = { capitulo_id: cap.id, ordem: i + 1, original_path: path };
            enviadas++;
            prog.definir(enviadas / totalPaginas, `Enviando cap. ${Number(c.numero)} — ${enviadas}/${totalPaginas} páginas`);
          }
        };
        await Promise.all([enviar(), enviar(), enviar()]);
        const paginas = checar(await sb.from("tr_paginas").insert(linhas).select());
        existentes.add(Number(c.numero));
        criados.push({ cap, paginas });
      } catch (e) { erros++; aviso(`Cap. ${c.numero}: ${e.message}`, "erro"); }
    }

    if (traduzir.checked && criados.length) {
      const total = criados.reduce((n, x) => n + x.paginas.length, 0);
      let base = 0, errosT = 0;
      for (const { cap, paginas } of criados) {
        const r = await traduzirLote(paginas.sort((a, b) => a.ordem - b.ordem), obra, modelo.value, (f, t, e) =>
          prog.definir((base + f) / total, `Traduzindo cap. ${Number(cap.numero)} — ${base + f}/${total} páginas${errosT + e ? ` · ${errosT + e} erro(s)` : ""}`));
        base += r.feitas; errosT += r.erros;
        if (r.parado) { aviso(r.parado, "erro"); break; }
      }
      erros += errosT;
    }
    aviso(erros ? `Importação terminou com ${erros} erro(s).` : `${criados.length} capítulo(s) importado(s)!`, erros ? "erro" : "");
    telaObra(obra.id);
  };

  return h("section", { class: "cartao form" },
    h("h2", {}, "Importar capítulos"),
    h("div", { class: "explica" },
      h("p", {}, h("b", {}, "Do comix.to: "), "no Firefox do Android, instale a extensão ",
        h("a", { href: "https://addons.mozilla.org/addon/comix-chapter-downloader/", target: "_blank", rel: "noopener" }, "Comix Downloader"),
        ", abra a obra, toque em Comics Downloader no menu ⋮ → Extensões, escolha os capítulos em CBZ e baixe. Depois escolha os arquivos aqui."),
      h("p", {}, "Também funciona com qualquer CBZ/ZIP de imagens ou com várias imagens soltas.")),
    h("label", {}, "Arquivos", entrada, info),
    lista,
    h("label", { class: "check" }, traduzir, "Traduzir e salvar logo depois de importar"),
    h("label", {}, "Modelo", modelo),
    btn, prog);
}

// ---------- importar obra do comix.to ----------
async function telaImportar(payload) {
  const site = location.origin + location.pathname;
  const area = h("div", {});

  async function mostrar(dados) {
    if (!dados.titulo) return aviso("Não encontrei o título da obra. Use a página da OBRA (não do capítulo).", "erro");
    let existente = null;
    if (dados.fonte_url) {
      const r = await sb.from("tr_obras").select("id, titulo").eq("fonte_url", dados.fonte_url).maybeSingle();
      existente = r.data;
    }
    const btnCriar = h("button", { class: "btn primario" }, "Criar obra");
    btnCriar.onclick = async () => {
      const fim = botaoCarregando(btnCriar, "Criando…");
      try {
        const obra = checar(await sb.from("tr_obras").insert({ ...dados, idioma_destino: config.idioma_destino }).select().single());
        // tenta guardar uma cópia da capa (se o site permitir)
        if (dados.capa_url) {
          try {
            const r = await fetch(dados.capa_url, { referrerPolicy: "no-referrer" });
            if (r.ok) {
              const b = await r.blob();
              const path = `${usuario.id}/${obra.id}/capa.${(b.type.split("/")[1] || "jpg").replace("jpeg", "jpg")}`;
              await sb.storage.from(BUCKET).upload(path, b, { upsert: true, contentType: b.type });
              await sb.from("tr_obras").update({ capa_path: path }).eq("id", obra.id);
            }
          } catch { /* fica com o link da capa */ }
        }
        aviso("Obra criada! Agora importe os capítulos.");
        location.hash = `#/obra/${obra.id}`;
      } catch (e) { aviso(e.message, "erro"); fim(); }
    };
    area.replaceChildren(h("section", { class: "obra-topo cartao" },
      h("div", { class: "capa grande" }, capaObra(dados)),
      h("div", { class: "obra-info" },
        h("h1", {}, dados.titulo),
        dados.titulo_alternativo && h("p", { class: "sub" }, dados.titulo_alternativo),
        h("p", { class: "tags" }, h("span", {}, TIPOS[dados.tipo]), h("span", {}, dados.idioma_origem === "auto" ? "Origem: automática" : dados.idioma_origem), ...(dados.generos || []).slice(0, 6).map((g) => h("span", {}, g))),
        dados.descricao && h("p", { class: "desc-import" }, dados.descricao),
        existente
          ? h("div", { class: "linha" }, h("span", {}, "Essa obra já está na sua lista. "), h("a", { class: "btn primario", href: `#/obra/${existente.id}` }, "Abrir obra"))
          : h("div", { class: "linha" }, btnCriar))));
    area.scrollIntoView({ behavior: "smooth" });
  }

  const html = h("textarea", { rows: 4, placeholder: "Cole aqui o HTML da página da obra (opcional)" });
  const btnColar = h("button", { class: "btn", type: "button" }, "Ler HTML colado");
  btnColar.onclick = () => {
    try { mostrar(obraDoHtml(html.value)); } catch (e) { aviso("Não consegui ler: " + e.message, "erro"); }
  };

  const btnGerar = h("button", { class: "btn primario", type: "button" }, "🔑 Gerar meu botão");
  const caixaBotao = h("div", { class: "form", hidden: true });
  btnGerar.onclick = async () => {
    if (caixaBotao.dataset.ok && !confirm("Gerar um botão novo? O botão antigo para de funcionar.")) return;
    const fim = botaoCarregando(btnGerar, "Gerando…");
    try {
      const { token } = await chamar("gerar_token_importacao");
      const loader = `javascript:(()=>{window.__TDO_TOKEN='${token}';var s=document.createElement('script');s.type='module';s.src='${site}js/puxar.js?v='+Date.now();document.head.appendChild(s)})()`;
      const btnCop = h("button", { class: "btn sucesso", type: "button" }, "📋 Copiar código do botão");
      btnCop.onclick = async () => {
        try { await navigator.clipboard.writeText(loader); }
        catch { const t = h("textarea", {}, loader); document.body.append(t); t.select(); document.execCommand("copy"); t.remove(); }
        aviso("Código copiado! Agora crie o favorito.");
      };
      caixaBotao.replaceChildren(
        h("p", { class: "estado ok" }, "● Botão pronto (é só seu — não compartilhe)"),
        btnCop,
        h("details", {}, h("summary", {}, "Ver o código"), h("pre", { class: "codigo" }, loader)));
      caixaBotao.hidden = false;
      caixaBotao.dataset.ok = "1";
      btnGerar.textContent = "Gerar outro botão";
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  tela(
    h("p", { class: "trilha" }, h("a", { href: "#/obras" }, "Obras"), " › Importar"),
    h("h1", {}, "Puxar obras do comix.to"),
    area,
    h("section", { class: "cartao form" },
      h("h2", {}, "Botão “Puxar para o Tradutor”"),
      h("p", { class: "sub" }, "Funciona dentro do comix.to, no seu navegador: lê a obra e as páginas dos capítulos que o site mostra para você e manda direto para cá — sem baixar arquivo nenhum."),
      h("ol", { class: "passos" },
        h("li", {}, "Toque em ", h("b", {}, "Gerar meu botão"), " e depois em ", h("b", {}, "Copiar código do botão"), "."),
        h("li", {}, "No Chrome do celular, salve qualquer página nos favoritos (☆). Edite esse favorito: nome ", h("b", {}, "Tradutor"), "; no endereço, apague tudo e cole o código."),
        h("li", {}, "No comix.to, abra a ", h("b", {}, "obra"), " ou um ", h("b", {}, "capítulo"), ". Toque na barra de endereço, digite ", h("b", {}, "Tradutor"), " e toque no favorito com a estrela."),
        h("li", {}, "Aparece um painel embaixo: na página da obra, marque os capítulos e toque em ", h("b", {}, "Importar marcados"), ". Num capítulo, use ", h("b", {}, "Este + próximos"), " para puxar vários seguidos (ex.: abra o capítulo 1 e peça 50)."),
        h("li", {}, "Deixe a aba aberta até terminar. Depois, aqui na obra, toque em ", h("b", {}, "✨ Traduzir pendentes"), ".")),
      btnGerar, caixaBotao),
    h("section", { class: "cartao form" },
      h("h2", {}, "Outras formas"),
      h("p", {}, h("b", {}, "Baixar em ZIP: "), "o mesmo painel do botão também tem “⬇ ZIP deste” e “⬇ Baixar marcados (ZIP)”. No computador, dá para usar a extensão ",
        h("a", { href: `${site}downloads/comix-zip-extensao.zip`, download: "" }, "Comix ZIP (baixar)"),
        " — extraia, abra chrome://extensions, ligue o modo do desenvolvedor e use “Carregar sem compactação”."),
      h("details", {}, h("summary", {}, "Colar o HTML da página da obra"), html, btnColar),
      h("p", { class: "sub" }, "Ou baixe os capítulos em CBZ (extensão ",
        h("a", { href: "https://addons.mozilla.org/addon/comix-chapter-downloader/", target: "_blank", rel: "noopener" }, "Comix Downloader"),
        " no Firefox) e use ", h("b", {}, "📦 Importar CBZ/ZIP"), " na obra.")),
  );

  if (payload) {
    try { await mostrar(normalizarObraComix(decodificar(payload))); }
    catch (e) { aviso("Link de importação inválido: " + e.message, "erro"); }
  }
}

// ---------- leitor ----------
async function telaLeitor(id) {
  tela(h("div", { class: "carregando" }, "Carregando…"));
  const cap = checar(await sb.from("tr_capitulos").select("*, obras:tr_obras(id, titulo)").eq("id", id).single());
  const paginas = checar(await sb.from("tr_paginas").select("*").eq("capitulo_id", id).order("ordem"));
  const caps = checar(await sb.from("tr_capitulos").select("id, numero").eq("obra_id", cap.obra_id).order("numero"));
  const i = caps.findIndex((c) => c.id === id);
  let original = false;
  const pilha = h("div", { class: "leitor" });
  const desenhar = () => pilha.replaceChildren(...paginas.map((p) => imgAssinada(original ? p.original_path : p.traduzida_path || p.original_path)));
  const btnTroca = h("button", { class: "btn" }, "Ver original");
  btnTroca.onclick = () => { original = !original; btnTroca.textContent = original ? "Ver traduzida" : "Ver original"; desenhar(); };
  const navegacao = () => h("div", { class: "linha centro-l" },
    caps[i - 1] && h("a", { class: "btn", href: `#/ler/${caps[i - 1].id}` }, "‹ Cap. anterior"),
    h("a", { class: "btn", href: `#/obra/${cap.obras.id}` }, cap.obras.titulo),
    caps[i + 1] && h("a", { class: "btn", href: `#/ler/${caps[i + 1].id}` }, "Próximo cap. ›"));
  desenhar();
  tela(
    h("div", { class: "cabecalho" }, h("h1", {}, `${cap.obras.titulo} — Cap. ${Number(cap.numero)}`), btnTroca),
    navegacao(), pilha, navegacao(),
  );
}

// ---------- conexão com a OpenAI ----------
async function telaConexao(codigo) {
  const codigoBM = /^bm_[0-9a-f]{64}$/.test(codigo || "") ? codigo : null;
  if (codigo) history.replaceState(null, "", "#/conexao"); // o código não fica no histórico
  tela(h("div", { class: "carregando" }, "Verificando conexão…"));
  let status = { conectado: false };
  try { status = await chamar("status"); } catch (e) { aviso(e.message, "erro"); }
  $("#pontoConexao").classList.toggle("on", !!status.conectado);

  // ----- conta do ChatGPT -----
  const retorno = h("input", { type: "url", placeholder: "http://127.0.0.1:1455/auth/callback?code=…", autocomplete: "off" });
  const btnConcluir = h("button", { class: "btn sucesso", type: "submit" }, "Concluir conexão");
  const passo2 = h("form", {
    class: "passo2", hidden: true,
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (!retorno.value.trim()) return aviso("Cole o endereço que apareceu depois de entrar.", "erro");
      const fim = botaoCarregando(btnConcluir, "Conectando…");
      try {
        const r = await chamar("chatgpt_concluir", { retorno: retorno.value.trim() });
        aviso(`Conta do ChatGPT conectada${r.email ? ` (${r.email})` : ""}!`);
        telaConexao();
      } catch (e) { aviso(e.message, "erro"); fim(); }
    },
  },
    h("p", {}, h("b", {}, "Depois de entrar e permitir, "), "o navegador vai abrir uma página que ", h("b", {}, "não carrega"), " (endereço começando com ", h("code", {}, "127.0.0.1"), "). Isso é normal: toque na barra de endereço, copie o endereço inteiro e cole aqui."),
    retorno, btnConcluir);

  const btnEntrar = h("button", { class: "btn chatgpt", type: "button" }, h("span", { class: "logo-gpt" }, "◎"), status.chatgpt ? "Entrar de novo com o ChatGPT" : "Continuar com o ChatGPT");
  btnEntrar.onclick = async () => {
    const aba = window.open("about:blank", "_blank");
    const fim = botaoCarregando(btnEntrar, "Abrindo…");
    try {
      const { url } = await chamar("chatgpt_iniciar");
      if (aba) aba.location.href = url; else window.open(url, "_blank") || (location.href = url);
      passo2.hidden = false;
      retorno.value = "";
      passo2.scrollIntoView({ behavior: "smooth" });
    } catch (e) { aba?.close(); aviso(e.message, "erro"); }
    fim();
  };
  const btnSairGpt = h("button", { class: "btn perigo", type: "button" }, "Desconectar ChatGPT");
  btnSairGpt.onclick = async () => {
    if (!confirm("Desconectar sua conta do ChatGPT deste site?")) return;
    const fim = botaoCarregando(btnSairGpt, "Desconectando…");
    try {
      const r = await chamar("chatgpt_desconectar");
      aviso(r.revogado ? "ChatGPT desconectado." : "Desconectado aqui. Para garantir, remova o app em ChatGPT → Configurações → Conexões de login.");
      telaConexao();
    } catch (e) { aviso(e.message, "erro"); fim(); }
  };

  const cartaoGpt = h("section", { class: "cartao form" },
    h("h2", {}, "Sua conta do ChatGPT"),
    h("p", { class: `estado ${status.chatgpt ? "ok" : ""}` },
      status.chatgpt ? `● Conectado${status.chatgpt.email ? ` — ${status.chatgpt.email}` : ""}` : "○ Não conectado"),
    h("div", { class: "explica" },
      h("p", {}, "Usa o seu plano do ChatGPT (", h("b", {}, "Plus ou Pro"), ") para traduzir, sem chave de API e sem cobrança extra — conta no limite de uso do seu plano."),
      h("p", {}, "É o login oficial da OpenAI (“Sign in with ChatGPT”). O site não vê suas conversas.")),
    h("div", { class: "linha" }, btnEntrar, status.chatgpt && btnSairGpt),
    passo2);

  // ----- chave de API (alternativa) -----
  const chave = h("input", { type: "password", placeholder: "sk-...", autocomplete: "off" });
  const btnConectar = h("button", { class: "btn primario", type: "submit" }, status.chave ? "Trocar chave" : "Salvar chave");
  const btnRemover = h("button", { class: "btn perigo", type: "button" }, "Remover chave");
  btnRemover.onclick = async () => {
    if (!confirm("Remover a chave da OpenAI deste site?")) return;
    await chamar("remover_chave");
    aviso("Chave removida.");
    telaConexao();
  };
  const formChave = h("form", {
    class: "form",
    onsubmit: async (ev) => {
      ev.preventDefault();
      const fim = botaoCarregando(btnConectar, "Testando a chave…");
      try {
        await chamar("salvar_chave", { chave: chave.value });
        aviso("Chave salva!");
        telaConexao();
      } catch (e) { aviso(e.message, "erro"); fim(); }
    },
  },
    h("p", { class: `estado ${status.chave ? "ok" : ""}` }, status.chave ? `● Chave terminada em …${status.chave.final}` : "○ Nenhuma chave"),
    h("p", { class: "sub" }, "Cobrança separada por uso, em platform.openai.com/api-keys. Só precisa disso se não quiser usar o plano do ChatGPT."),
    h("label", {}, "Chave de API", chave),
    h("div", { class: "linha" }, btnConectar, status.chave && btnRemover));
  const cartaoChave = h("details", { class: "cartao", open: !!status.chave && !status.chatgpt },
    h("summary", {}, h("b", {}, "Alternativa: chave de API")), formChave);

  // ----- qual usar -----
  let escolha = null;
  if (status.chatgpt && status.chave) {
    const op = (v, t) => {
      const r = h("input", { type: "radio", name: "provedor", value: v, checked: status.provedor === v });
      r.onchange = async () => { await chamar("usar_provedor", { provedor: v }); aviso(`Traduzindo com: ${t}`); telaConexao(); };
      return h("label", { class: "check" }, r, t);
    };
    escolha = h("section", { class: "cartao form" }, h("h2", {}, "Usar para traduzir"),
      op("chatgpt", "Plano do ChatGPT"), op("api", "Chave de API"));
  }

  // ----- modelo -----
  const selModelo = h("select", {}, h("option", { value: config.modelo }, config.modelo));
  const outro = h("input", { placeholder: "ou digite o nome do modelo" });
  const destino = h("select", {}, DESTINOS.map((d) => h("option", { value: d, selected: config.idioma_destino === d }, d)));
  const btnSalvar = h("button", { class: "btn primario", type: "submit" }, "Salvar preferências");
  if (status.conectado) {
    chamar("listar_modelos").then(({ modelos, recomendados }) => {
      const grupoR = h("optgroup", { label: "Recomendados" }, recomendados.map((m) => h("option", { value: m, selected: m === config.modelo }, m)));
      const grupoT = h("optgroup", { label: "Todos os modelos da sua conta" }, modelos.filter((m) => !recomendados.includes(m)).map((m) => h("option", { value: m, selected: m === config.modelo }, m)));
      selModelo.replaceChildren(grupoR, grupoT);
      if (!modelos.includes(config.modelo) && modelos.length) {
        // o modelo salvo não existe nesta conta: troca o padrão pelo melhor disponível
        const novo = recomendados[0] || modelos[0];
        selModelo.value = novo;
        sb.from("tr_configuracoes").upsert({ user_id: usuario.id, modelo: novo, updated_at: new Date().toISOString() }).select().single()
          .then(({ data }) => { if (data) { config = data; aviso(`Modelo padrão ajustado para ${novo}`); } });
      }
    }).catch((e) => aviso(e.message, "erro"));
  }
  const formModelo = h("form", {
    class: "cartao form",
    onsubmit: async (ev) => {
      ev.preventDefault();
      const fim = botaoCarregando(btnSalvar, "Salvando…");
      try {
        const dados = { user_id: usuario.id, modelo: outro.value.trim() || selModelo.value, idioma_destino: destino.value, updated_at: new Date().toISOString() };
        config = checar(await sb.from("tr_configuracoes").upsert(dados).select().single());
        aviso(`Modelo padrão: ${config.modelo}`);
        outro.value = "";
      } catch (e) { aviso(e.message, "erro"); }
      fim();
    },
  },
    h("h2", {}, "Modelo de tradução"),
    !status.conectado && h("p", { class: "vazio" }, "Conecte sua conta para ver a lista de modelos disponíveis."),
    h("label", {}, "Modelo padrão", selModelo, outro),
    h("label", {}, "Idioma padrão de destino", destino),
    h("div", { class: "explica" },
      h("p", {}, h("b", {}, "Dica: "), "o modelo mais novo e mais forte da lista dá a melhor tradução e posiciona melhor os balões. Os menores (mini) são mais rápidos e gastam menos do seu limite.")),
    btnSalvar);

  tela(h("h1", {}, "Conexões"),
    h("div", { class: "grade-conexao" },
      h("div", { class: "coluna" }, cartaoGpt, cartaoChave, escolha),
      h("div", { class: "coluna" }, cartaoBetterManga(codigoBM), formModelo, cartaoArmazenamento())));
}

// ---------- armazenamento: mostra o espaço e apaga arquivos que nenhuma página usa mais ----------
// Busca todas as linhas (o banco devolve no máximo 1000 por vez).
async function todasLinhas(consulta) {
  const tudo = [];
  for (let de = 0; ; de += 1000) {
    const parte = checar(await consulta().range(de, de + 999));
    tudo.push(...parte);
    if (parte.length < 1000) return tudo;
  }
}
const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
function cartaoArmazenamento() {
  const info = h("p", { class: "sub" }, "Imagens originais, traduzidas e partes redesenhadas da sua conta (o plano grátis tem 1 GB).");
  const btnVer = h("button", { class: "btn" }, "📊 Ver espaço usado");
  const btnLimpar = h("button", { class: "btn perigo", hidden: true }, "🧹 Apagar o que sobrou");
  let sobras = [];
  btnVer.onclick = async () => {
    const fim = botaoCarregando(btnVer, "Contando…");
    try {
      const [arquivos, pgs, obras] = await Promise.all([
        listarPasta(usuario.id),
        todasLinhas(() => sb.from("tr_paginas").select("id, original_path, traduzida_path, baloes").order("id")),
        todasLinhas(() => sb.from("tr_obras").select("id, capa_path").order("id")),
      ]);
      const usados = new Set([...obras.map((o) => o.capa_path),
        ...pgs.flatMap((p) => [p.original_path, p.traduzida_path, ...(p.baloes || []).map((b) => b?.repintura?.path)])].filter(Boolean));
      const umaHora = Date.now() - 3600_000; // nada recente: pode ser uma tradução em andamento
      sobras = arquivos.filter((a) => !usados.has(a.path) && a.quando && a.quando < umaHora);
      const total = arquivos.reduce((t, a) => t + a.tamanho, 0), lixo = sobras.reduce((t, a) => t + a.tamanho, 0);
      info.replaceChildren(
        h("b", {}, `${arquivos.length} arquivos · ${mb(total)}`), h("br"),
        `Em uso: ${arquivos.length - sobras.length} (${mb(total - lixo)})`, h("br"),
        sobras.length ? `Sobrando de capítulos apagados e versões antigas: ${sobras.length} (${mb(lixo)})` : "Nada sobrando. ✔");
      btnLimpar.hidden = !sobras.length;
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };
  btnLimpar.onclick = async () => {
    if (!confirm(`Apagar ${sobras.length} arquivo(s) que nenhuma página usa (${mb(sobras.reduce((t, a) => t + a.tamanho, 0))})? As páginas, traduções e o que está no Better Mangá não mudam.`)) return;
    const fim = botaoCarregando(btnLimpar, "Apagando…");
    try {
      await apagarArquivos(sobras.map((a) => a.path));
      aviso(`${sobras.length} arquivo(s) apagados.`);
      btnLimpar.hidden = true; sobras = [];
      fim(); btnVer.click();
    } catch (e) { aviso(e.message, "erro"); fim(); }
  };
  return h("section", { class: "cartao form" }, h("h2", {}, "Armazenamento"), info, h("div", { class: "linha" }, btnVer, btnLimpar));
}

// ---------- links públicos (JSON im1, im2…) e Better Mangá ----------
const BM_SITE = "https://bettermanga.net";
const TIPOS_BM = ["Manhwa", "Manga", "Manhua", "Webtoon", "Comic", "HQ", "Shoujo", "Yaoi", "Yuri", "Hentai", "English", "One-shot", "Doujinshi"];
const TIPO_PARA_BM = { manhwa: "Manhwa", manga: "Manga", manhua: "Manhua", comic: "Comic", outro: "Comic" };
const STATUS_BM = ["Em andamento", "Completo", "Hiato", "Cancelado"];
// Gêneros do comix.to (inglês) no nome usado no Better Mangá.
const GENEROS_PT = {
  action: "Ação", adventure: "Aventura", comedy: "Comédia", drama: "Drama", fantasy: "Fantasia", romance: "Romance",
  "martial arts": "Artes Marciais", "school life": "Vida escolar", isekai: "Isekai", reincarnation: "Reencarnação",
  regression: "Regressão", "slice of life": "Cotidiano", supernatural: "Sobrenatural", magic: "Magia", mystery: "Mistério",
  horror: "Terror", psychological: "Psicológico", historical: "Histórico", "sci-fi": "Ficção Científica",
  "science fiction": "Ficção Científica", sports: "Esportes", thriller: "Suspense", tragedy: "Tragédia", harem: "Harém",
  ecchi: "Ecchi", seinen: "Seinen", shounen: "Shounen", shoujo: "Shoujo", josei: "Josei", murim: "Murim",
  cultivation: "Cultivo", "video games": "Video Games", system: "Sistema", survival: "Sobrevivência",
  apocalypse: "Apocalipse", "post-apocalyptic": "Apocalipse", demons: "Demônios", dungeon: "Dungeon", crime: "Crime",
  "urban fantasy": "Fantasia Urbana", "dark fantasy": "Fantasia Sombria", "time travel": "Viagem no Tempo", gore: "Gore",
  military: "Militar", music: "Música", cooking: "Gastronomia", medical: "Médico", mecha: "Mecha", monsters: "Monstros",
  vampires: "Vampiros", villainess: "Vilã", revenge: "Vingança", adaptation: "Adaptação", "full color": "Full color",
  "long strip": "Long strip", "web comic": "Web Comic",
};
const generosPt = (lista) => [...new Set((lista || []).map((g) => GENEROS_PT[String(g).trim().toLowerCase()] || String(g).trim()).filter(Boolean))];
const linkObraBM = (slug) => `${BM_SITE}/obra/${encodeURIComponent(slug)}`;
const nomeArquivo = (s) => String(s || "obra").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "obra";
const numArquivo = (n) => { const [i, d] = String(Number(n)).split("."); return i.padStart(3, "0") + (d ? "." + d : ""); };
const jsonLinks = (links) => JSON.stringify(links, null, 2);

function salvarComo(conteudo, nome, tipo = "application/json") {
  globalThis.TDOCore.salvarArquivo(conteudo instanceof Blob ? conteudo : new Blob([conteudo], { type: tipo }), nome);
}
async function copiar(texto, campo) {
  try { await navigator.clipboard.writeText(texto); aviso("Copiado!"); }
  catch { if (campo) { campo.focus(); campo.select(); } aviso("Selecionei o texto: use o copiar do celular.", "erro"); }
}

// JSON de um capítulo: {"im1": "link", "im2": "link", …}, na ordem das páginas.
function painelJsonCapitulo(cap, obra) {
  const saida = h("div", { class: "form sem-margem" });
  const gerar = async (usarOriginal = false) => {
    saida.replaceChildren(h("p", { class: "sub" }, "Publicando as páginas e gerando os links…"));
    try {
      const r = await chamar("publicar_capitulo", { capitulo_id: cap.id, usar_original: usarOriginal });
      if (!r.ok) {
        const btnOrig = h("button", { class: "btn" }, "Usar a original nessas páginas");
        btnOrig.onclick = () => gerar(true);
        saida.replaceChildren(
          h("p", { class: "alerta" }, `Faltam traduzir as páginas ${r.faltando.join(", ")}.`),
          h("p", { class: "sub" }, "Traduza e salve essas páginas, ou use a imagem original nelas (bom para páginas sem texto)."),
          h("div", { class: "linha" }, btnOrig));
        return;
      }
      const texto = jsonLinks(r.json);
      const area = h("textarea", { class: "json-links", rows: Math.min(14, r.paginas.length + 2), readonly: true, spellcheck: "false" }, texto);
      const btnCopiar = h("button", { class: "btn primario" }, "📋 Copiar JSON");
      btnCopiar.onclick = () => copiar(texto, area);
      const btnBaixar = h("button", { class: "btn" }, "⬇ Baixar .json");
      btnBaixar.onclick = () => salvarComo(texto, `${nomeArquivo(obra.titulo)}-cap-${numArquivo(cap.numero)}.json`);
      saida.replaceChildren(
        h("p", { class: "sub" }, `${r.paginas.length} página(s): im1 é a primeira.`,
          r.faltando?.length ? ` As páginas ${r.faltando.join(", ")} estão com a imagem original.` : ""),
        area,
        h("div", { class: "linha" }, btnCopiar, btnBaixar),
        h("p", { class: "dica" }, "Os links são públicos e fixos. Se refizer a tradução, gere de novo: o endereço continua o mesmo e a imagem é trocada."));
    } catch (e) { saida.replaceChildren(h("p", { class: "alerta" }, e.message)); }
  };
  gerar();
  return h("section", { class: "cartao form" }, h("h2", {}, `JSON dos links — Cap. ${Number(cap.numero)}`), saida);
}

// JSON de todos os capítulos da obra (um arquivo por capítulo; dá para baixar tudo num ZIP).
function painelJsonObra(obra, caps) {
  const ordenados = [...caps].sort((a, b) => Number(a.numero) - Number(b.numero));
  const usarOriginal = h("input", { type: "checkbox" });
  const btn = h("button", { class: "btn primario", disabled: !ordenados.length }, `Gerar JSON de ${ordenados.length} capítulo(s)`);
  const btnZip = h("button", { class: "btn", hidden: true }, "⬇ Baixar todos (.zip)");
  const prog = barraProgresso();
  prog.hidden = true;
  const lista = h("div", { class: "lista-json" });
  const prontos = [];
  const linhaCap = (c, ...resto) => h("div", { class: "item-json" }, h("strong", {}, `Cap. ${Number(c.numero)}`), ...resto);
  btn.onclick = async () => {
    btn.disabled = true; btnZip.hidden = true; prog.hidden = false;
    lista.replaceChildren(); prontos.length = 0;
    for (const [i, c] of ordenados.entries()) {
      prog.definir(i / ordenados.length, `Cap. ${Number(c.numero)} (${i + 1}/${ordenados.length})…`);
      try {
        const r = await chamar("publicar_capitulo", { capitulo_id: c.id, usar_original: usarOriginal.checked });
        if (!r.ok) { lista.append(linhaCap(c, h("span", { class: "aviso-item" }, `faltam as páginas ${r.faltando.join(", ")}`))); continue; }
        const texto = jsonLinks(r.json);
        const nome = `${nomeArquivo(obra.titulo)}-cap-${numArquivo(c.numero)}.json`;
        prontos.push({ nome, texto });
        const bc = h("button", { class: "btn", title: "Copiar" }, "📋");
        bc.onclick = () => copiar(texto);
        const bb = h("button", { class: "btn", title: "Baixar" }, "⬇");
        bb.onclick = () => salvarComo(texto, nome);
        lista.append(linhaCap(c, h("small", { class: "estica" }, `${r.paginas.length} páginas`), bc, bb));
      } catch (e) { lista.append(linhaCap(c, h("span", { class: "aviso-item" }, e.message))); }
    }
    prog.definir(1, `${prontos.length} de ${ordenados.length} capítulo(s) com JSON.`);
    btnZip.hidden = !prontos.length;
    btn.disabled = false;
  };
  btnZip.onclick = async () => {
    const zip = new globalThis.TDOCore.Zip();
    for (const p of prontos) await zip.adicionar(p.nome, new Blob([p.texto], { type: "application/json" }));
    salvarComo(zip.gerar(), `${nomeArquivo(obra.titulo)}-json.zip`);
  };
  return h("section", { class: "cartao form" },
    h("h2", {}, "JSON dos links (todos os capítulos)"),
    h("p", { class: "sub" }, "Um JSON por capítulo, só com os links das páginas traduzidas: {\"im1\": \"…\", \"im2\": \"…\"}."),
    h("label", { class: "check" }, usarOriginal, "nas páginas sem tradução, usar a imagem original"),
    h("div", { class: "linha" }, btn, btnZip), prog, lista);
}

// Cartão em Conexões: liga com o código gerado no painel do Better Mangá (vem pronto no link #/conexao/bm_…).
function cartaoBetterManga(codigoRecebido) {
  const estado = h("p", { class: "estado" }, "Verificando…");
  const corpo = h("div", { class: "form sem-margem" });
  const cartao = h("section", { class: `cartao form${codigoRecebido ? " destaque" : ""}` }, h("h2", {}, "Seu site Better Mangá"), estado, corpo);
  const linkPainel = () => h("a", { class: "btn", href: `${BM_SITE}/admin/tradutor`, target: "_blank", rel: "noopener" }, "Painel do Better Mangá ↗");
  const montar = async () => {
    let st = { ligado: false };
    try { st = await chamar("bettermanga_status"); } catch (e) { aviso(e.message, "erro"); }
    if (st.ligado && !codigoRecebido) {
      estado.className = `estado ${st.problema ? "" : "ok"}`;
      estado.textContent = st.problema ? "⚠ A ligação parou de funcionar" : `● Ligado${st.admin ? ` — conta ${st.admin}` : ""}`;
      const btnDesligar = h("button", { class: "btn perigo", type: "button" }, "Desligar");
      btnDesligar.onclick = async () => {
        if (!confirm("Desligar o Better Mangá deste site? As obras que já estão lá continuam no ar.")) return;
        const fim = botaoCarregando(btnDesligar, "Desligando…");
        try { await chamar("bettermanga_desligar"); aviso("Better Mangá desligado."); montar(); } catch (e) { aviso(e.message, "erro"); fim(); }
      };
      corpo.replaceChildren(
        st.problema
          ? h("p", { class: "alerta" }, st.problema)
          : h("p", { class: "sub" }, `${st.obras ?? 0} obra(s) do Tradutor no site. Envie pela página de cada obra: 🚀 Enviar ao Better Mangá.`),
        h("div", { class: "linha" }, linkPainel(), btnDesligar));
      return;
    }
    estado.className = "estado";
    estado.textContent = st.ligado ? "● Ligado (o código novo vai substituir o atual)" : "○ Não ligado";
    const campo = h("input", { placeholder: "bm_…", autocomplete: "off", spellcheck: "false", value: codigoRecebido || "" });
    const btn = h("button", { class: "btn primario", type: "submit" }, codigoRecebido ? "Confirmar ligação" : "Ligar");
    corpo.replaceChildren(h("form", {
      class: "form sem-margem",
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!campo.value.trim()) return aviso("Cole o código de ligação do Better Mangá.", "erro");
        const fim = botaoCarregando(btn, "Ligando…");
        try {
          const r = await chamar("bettermanga_ligar", { codigo: campo.value.trim() });
          aviso(`Better Mangá ligado${r.admin ? ` (conta ${r.admin})` : ""}!`);
          codigoRecebido = null;
          cartao.classList.remove("destaque");
          montar();
        } catch (e) { aviso(e.message, "erro"); fim(); }
      },
    },
      h("div", { class: "explica" }, h("ol", {},
        h("li", {}, "No Better Mangá, entre com a conta de administrador e abra ", h("b", {}, "Painel → Tradutor de Obras"), "."),
        h("li", {}, "Toque em ", h("b", {}, "Ligar ao Tradutor"), ": esta página abre com o código preenchido."),
        h("li", {}, "Confirme aqui. Depois é só usar o 🚀 Enviar ao Better Mangá em cada obra."))),
      h("label", {}, "Código de ligação", campo),
      h("div", { class: "linha" }, btn, linkPainel())));
    if (codigoRecebido) setTimeout(() => cartao.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  };
  montar();
  return cartao;
}

// Lista de obras do Better Mangá (para juntar a obra do Tradutor com uma que já está no site).
function listaSeries(lista, aoEscolher) {
  if (!lista?.length) return h("p", { class: "sub" }, "Nenhuma obra encontrada.");
  return h("div", { class: "lista-json" }, lista.map((s) => {
    const b = h("button", { class: "btn", type: "button", disabled: !!s.ligada }, s.ligada ? "já ligada a outra" : "Juntar com esta");
    b.onclick = () => aoEscolher(s);
    return h("div", { class: "item-json" },
      s.capa ? h("img", { src: s.capa, alt: "", class: "mini-capa", referrerpolicy: "no-referrer", loading: "lazy" }) : null,
      h("div", { class: "nome-import" },
        h("a", { href: linkObraBM(s.slug), target: "_blank", rel: "noopener" }, s.titulo),
        h("small", {}, `${s.tipo} · ${s.capitulos} cap. · ${s.publicada ? "publicada" : "rascunho"}`)),
      b);
  }));
}

// Painel da obra: envia a obra (se precisar) e os capítulos marcados, um por vez.
function painelBetterManga(obra, caps, capInicial = null) {
  const caixa = h("section", { class: "cartao form" }, h("h2", {}, "🚀 Enviar ao Better Mangá"), h("p", { class: "sub" }, "Verificando a ligação…"));
  const parar = (msg, ...extra) => caixa.replaceChildren(h("h2", {}, "🚀 Enviar ao Better Mangá"), h("p", { class: "alerta" }, msg), ...extra);
  (async () => {
    let st;
    try { st = await chamar("bettermanga_status"); } catch (e) { return parar(e.message); }
    if (!st.ligado || st.problema) {
      return parar(st.problema || "O Better Mangá ainda não está ligado a este site.",
        h("div", { class: "linha" }, h("a", { class: "btn primario", href: "#/conexao" }, "Ligar o Better Mangá")));
    }
    let info;
    try { info = await chamar("bettermanga_obra", { obra_id: obra.id }); } catch (e) { return parar(e.message); }
    formEnvio(caixa, obra, caps, info, capInicial);
  })();
  return caixa;
}

function formEnvio(caixa, obra, caps, info, capInicial) {
  const serie = info.serie;
  const noSite = new Set((info.numeros || []).map(Number));
  const doTradutor = new Set((info.do_tradutor || []).map(Number));
  let juntarCom = null;

  const f = {
    titulo: h("input", { value: serie?.titulo || obra.titulo || "", maxlength: 200 }),
    alt: h("input", { value: obra.titulo_alternativo || "", placeholder: "Separe com vírgula" }),
    sinopse: h("textarea", { rows: 4, placeholder: "Sinopse que aparece no site" }, obra.descricao || ""),
    tipo: h("select", {}, TIPOS_BM.map((t) => h("option", { value: t, selected: t === (serie?.tipo || TIPO_PARA_BM[obra.tipo] || "Comic") }, t))),
    status: h("select", {}, STATUS_BM.map((x) => h("option", { value: x, selected: x === (serie?.status || "Em andamento") }, x))),
    generos: h("input", { value: generosPt(obra.generos).join(", "), placeholder: "Ação, Fantasia, Romance" }),
  };
  const lerDados = () => ({
    titulo: f.titulo.value.trim(), alternativos: f.alt.value.trim(), sinopse: f.sinopse.value.trim(),
    tipo: f.tipo.value, status: f.status.value,
    generos: f.generos.value.split(/[,;]+/).map((g) => g.trim()).filter(Boolean),
  });
  const camposObra = h("div", { class: "form sem-margem" },
    h("label", {}, "Título no site", f.titulo),
    h("label", {}, "Títulos alternativos", f.alt),
    h("label", {}, "Sinopse", f.sinopse),
    h("div", { class: "grade2" }, h("label", {}, "Formato", f.tipo), h("label", {}, "Situação", f.status)),
    h("label", {}, "Gêneros", h("small", {}, "Separados por vírgula, com os nomes do site."), f.generos));

  const juntarInfo = h("p", { class: "estado ok", hidden: true });
  const conflito = h("div", { class: "conflito", hidden: true });
  const escolher = (s) => {
    juntarCom = s;
    conflito.hidden = true;
    camposObra.hidden = true;
    const cancelar = h("button", { class: "link", type: "button" }, "cancelar");
    cancelar.onclick = () => { juntarCom = null; juntarInfo.hidden = true; camposObra.hidden = false; };
    juntarInfo.replaceChildren("Vai juntar com: ", h("b", {}, s.titulo), ` (${s.capitulos} cap. no site) `, cancelar);
    juntarInfo.hidden = false;
  };
  const mostrarConflito = (lista, motivo) => {
    conflito.replaceChildren(
      h("p", { class: "alerta" }, motivo || "Já existe obra com esse nome no Better Mangá."),
      h("p", { class: "sub" }, "Junte com a que já está lá (os capítulos entram nela) ou mude o título e envie de novo."),
      listaSeries(lista, escolher));
    conflito.hidden = false;
    conflito.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const atualizar = h("input", { type: "checkbox" });
  const topo = h("div", { class: "form sem-margem" });
  if (serie) {
    camposObra.hidden = true;
    atualizar.onchange = () => { camposObra.hidden = !atualizar.checked; };
    topo.append(
      h("p", { class: "estado ok" }, "● Já está no site: ", h("a", { href: linkObraBM(serie.slug), target: "_blank", rel: "noopener" }, `${serie.titulo} ↗`)),
      h("p", { class: "sub" }, `${serie.publicada ? "Publicada" : "Rascunho (só a equipe vê)"} · ${serie.capitulos} capítulo(s) lá · ${serie.tipo}`),
      h("label", { class: "check" }, atualizar, "atualizar os dados da obra lá (título, sinopse, capa, formato, gêneros)"));
  } else {
    const campoBusca = h("input", { placeholder: "Nome da obra no Better Mangá", value: obra.titulo || "" });
    const resultados = h("div", {});
    const btnBuscar = h("button", { class: "btn", type: "button" }, "Procurar");
    btnBuscar.onclick = async () => {
      const fim = botaoCarregando(btnBuscar, "Procurando…");
      try { resultados.replaceChildren(listaSeries((await chamar("bettermanga_buscar", { busca: campoBusca.value })).obras, escolher)); }
      catch (e) { aviso(e.message, "erro"); }
      fim();
    };
    const aviso1 = h("p", { class: "sub" }, "Procurando a obra no Better Mangá…");
    topo.append(aviso1,
      h("details", { class: "juntar" }, h("summary", {}, "A obra já existe no Better Mangá com outro nome? Junte com ela"),
        h("div", { class: "linha" }, campoBusca, btnBuscar), resultados),
      juntarInfo);
    // se a obra já existe lá com o mesmo nome (ou um dos nomes alternativos), vai só o capítulo
    const chave = (t) => String(t || "").normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const nomes = [obra.titulo, ...String(obra.titulo_alternativo || "").split(/[,;\n]+/)].map(chave).filter((n) => n.length >= 3);
    (async () => {
      try {
        const achadas = new Map();
        for (const nome of [obra.titulo, ...String(obra.titulo_alternativo || "").split(/[,;\n]+/)].filter(Boolean).slice(0, 4)) {
          for (const s2 of (await chamar("bettermanga_buscar", { busca: nome.trim().slice(0, 100) })).obras || []) achadas.set(s2.id, s2);
        }
        const igual = [...achadas.values()].find((s2) => nomes.includes(chave(s2.titulo)) || (s2.alternativos || []).some?.((a) => nomes.includes(chave(a))));
        if (igual && !juntarCom) {
          escolher(igual);
          aviso1.replaceChildren("✔ Essa obra já está no Better Mangá: ", h("b", {}, igual.titulo), ". Vão só os capítulos (os dados de lá não mudam).");
          aviso1.className = "estado ok";
        } else aviso1.textContent = "A obra ainda não está no site: vai entrar como obra nova com estes dados (dá para mudar depois no painel de lá).";
      } catch { aviso1.textContent = "A obra ainda não está no site: vai entrar como obra nova com estes dados (dá para mudar depois no painel de lá)."; }
    })();
  }

  const ordenados = [...caps].sort((a, b) => Number(a.numero) - Number(b.numero));
  const marcas = new Map();
  const listaCaps = h("div", { class: "lista-envio" }, ordenados.map((c) => {
    const n = Number(c.numero);
    const total = c.paginas.length;
    const prontas = c.paginas.filter((p) => PRONTAS.includes(p.status)).length;
    const marcado = capInicial ? c.id === capInicial : (!noSite.has(n) && total > 0 && prontas === total);
    const chk = h("input", { type: "checkbox", checked: marcado });
    marcas.set(c.id, chk);
    return h("label", { class: "item-envio" }, chk,
      h("span", { class: "nome-import" }, `Cap. ${n}`, c.titulo ? ` — ${c.titulo}` : ""),
      h("small", {}, `${prontas}/${total} traduzidas`),
      noSite.has(n) ? h("span", { class: `selo-site${doTradutor.has(n) ? "" : " outro"}` }, doTradutor.has(n) ? "no site" : "no site (outra fonte)") : null);
  }));
  const marcarTodos = h("button", { class: "link", type: "button" }, "marcar todos");
  marcarTodos.onclick = () => marcas.forEach((m) => { m.checked = true; });
  const desmarcar = h("button", { class: "link", type: "button" }, "desmarcar");
  desmarcar.onclick = () => marcas.forEach((m) => { m.checked = false; });

  const publicar = h("input", { type: "checkbox", checked: true });
  const substituir = h("input", { type: "checkbox" });
  const original = h("input", { type: "checkbox" });
  const btn = h("button", { class: "btn primario" }, "🚀 Enviar");
  const prog = barraProgresso();
  prog.hidden = true;
  const log = h("ul", { class: "log-envio" });
  const fimBox = h("div", {});

  btn.onclick = async () => {
    const escolhidos = ordenados.filter((c) => marcas.get(c.id).checked);
    const enviarObra = !serie || atualizar.checked || !!juntarCom;
    if (!escolhidos.length && !enviarObra) return aviso("Marque pelo menos um capítulo.", "erro");
    btn.disabled = true; prog.hidden = false;
    log.replaceChildren(); fimBox.replaceChildren();
    let atual = serie, enviados = 0, problemas = 0;
    try {
      if (enviarObra) {
        prog.definir(0, "Enviando a obra…");
        const r = await chamar("bettermanga_enviar_obra", { obra_id: obra.id, serie_id: juntarCom?.id || null, atualizar: atualizar.checked, dados: lerDados() });
        if (r.ok === false && r.conflito) { prog.hidden = true; btn.disabled = false; return mostrarConflito(r.conflito, r.motivo); }
        atual = r.serie;
        log.append(h("li", { class: "ok" }, r.criada ? `Obra criada no site: ${atual.titulo}` : r.ligada ? `Obra juntada com: ${atual.titulo}` : "Dados da obra atualizados."));
      }
      for (const [i, c] of escolhidos.entries()) {
        prog.definir(i / escolhidos.length, `Cap. ${Number(c.numero)} (${i + 1}/${escolhidos.length})…`);
        try {
          const r = await chamar("bettermanga_enviar_capitulo", { capitulo_id: c.id, publicar: publicar.checked, substituir: substituir.checked, usar_original: original.checked });
          if (r.ok === false) { problemas++; log.append(h("li", { class: "erro" }, `Cap. ${r.numero}: faltam traduzir as páginas ${r.faltando.join(", ")}.`)); continue; }
          atual = r.serie || atual;
          if (r.adicionados) { enviados++; log.append(h("li", { class: "ok" }, `Cap. ${r.numero}: enviado (${r.paginas} páginas)${publicar.checked ? "" : " como rascunho"}.`)); }
          else if (r.atualizados) { enviados++; log.append(h("li", { class: "ok" }, `Cap. ${r.numero}: substituído (${r.paginas} páginas).`)); }
          else log.append(h("li", {}, `Cap. ${r.numero}: ${r.pulados?.[0]?.motivo || "não mudou"}${substituir.checked ? "" : " (marque “substituir” para trocar)"}.`));
        } catch (e) {
          problemas++;
          log.append(h("li", { class: "erro" }, `Cap. ${Number(c.numero)}: ${e.message}`));
          if (/ligação|Ligue o Better|reconheceu/i.test(e.message)) break;
        }
      }
      prog.definir(1, `Pronto: ${enviados} capítulo(s) enviados${problemas ? ` · ${problemas} com problema` : ""}.`);
      if (atual) {
        fimBox.replaceChildren(h("div", { class: "linha" },
          h("a", { class: "btn sucesso", href: linkObraBM(atual.slug), target: "_blank", rel: "noopener" }, "Ver no Better Mangá ↗"),
          atual.publicada ? null : h("small", {}, "A obra está como rascunho: os leitores só veem quando for publicada.")));
      }
      aviso(problemas ? `Enviado com ${problemas} problema(s): veja a lista.` : "Enviado ao Better Mangá!", problemas ? "erro" : "");
    } catch (e) {
      aviso(e.message, "erro");
      log.append(h("li", { class: "erro" }, e.message));
    }
    btn.disabled = false;
  };

  caixa.replaceChildren(
    h("h2", {}, "🚀 Enviar ao Better Mangá"),
    topo, camposObra, conflito,
    h("div", { class: "linha entre" }, h("b", {}, "Capítulos"), h("span", {}, marcarTodos, " · ", desmarcar)),
    listaCaps,
    h("label", { class: "check" }, publicar, "publicar no site (os leitores veem a obra e os capítulos)"),
    h("label", { class: "check" }, substituir, "substituir os capítulos que já estão lá (só os enviados por aqui)"),
    h("label", { class: "check" }, original, "nas páginas sem tradução, usar a imagem original"),
    h("p", { class: "dica" }, "As páginas vão como links do armazenamento público do Tradutor; o Better Mangá guarda só os links."),
    btn, prog, log, fimBox);
}

// ---------- rotas ----------
async function rotear() {
  if (!usuario) return telaLogin();
  $("#topo").hidden = false;
  const [, rota, id, extra, extra2] = (location.hash || "#/obras").replace(/^#\//, "/").split("/");
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("ativo", a.dataset.nav === (rota === "conexao" ? "conexao" : "obras")));
  window.onresize = null;
  try {
    if (rota === "importar") await telaImportar(id);
    else if (rota === "obra" && id) await telaObra(id, extra === "enviar" ? (extra2 || true) : null);
    else if (rota === "capitulo" && id) await telaCapitulo(id);
    else if (rota === "pagina" && id) await telaPagina(id);
    else if (rota === "ler" && id) await telaLeitor(id);
    else if (rota === "conexao") await telaConexao(id);
    else await telaObras();
  } catch (e) {
    tela(h("div", { class: "cartao vazio" }, h("p", {}, "Algo deu errado: " + e.message), h("a", { class: "btn", href: "#/obras" }, "Voltar")));
  }
}

$("#btnSair").onclick = async () => { await sb.auth.signOut(); };
window.addEventListener("hashchange", rotear);

sb.auth.onAuthStateChange((evento, sessao) => {
  const novo = sessao?.user || null;
  const mudou = novo?.id !== usuario?.id;
  usuario = novo;
  if (mudou || evento === "INITIAL_SESSION") {
    // fora do callback para não travar o cliente do Supabase
    setTimeout(async () => {
      if (usuario) await carregarConfig().catch(() => {});
      // fila de outra conta não vale aqui
      const antes = fila.length;
      fila = usuario ? fila.filter((x) => !x.uid || x.uid === usuario.id) : fila;
      if (fila.length !== antes) salvarFila();
      if (!usuario) $("#tarefa").hidden = true; else atualizarPilula();
      rotear();
    }, 0);
  }
});
