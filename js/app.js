import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY, BUCKET } from "./config.js";
import { renderizar, canvasParaBlob, refinarBaloes, modoLimpeza, TIPOS_BALAO, MODOS_LIMPEZA } from "./render.js";
import { opcoesFontes, fonteDoBalao, carregarFonte } from "./fontes.js";
import { analisarArquivos, prepararImagem, obraDoHtml, normalizarObraComix, decodificar, bookmarklet } from "./importar.js";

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
  const { data } = await sb.from("configuracoes").select("*").eq("user_id", usuario.id).maybeSingle();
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
        };
        let salvo = obra
          ? checar(await sb.from("obras").update(dados).eq("id", obra.id).select().single())
          : checar(await sb.from("obras").insert(dados).select().single());
        const arq = f.capa.files[0];
        if (arq) {
          const path = `${usuario.id}/${salvo.id}/capa.${extensao(arq.name)}`;
          checar(await sb.storage.from(BUCKET).upload(path, arq, { upsert: true, contentType: arq.type }));
          cacheUrl.delete(path);
          salvo = checar(await sb.from("obras").update({ capa_path: path }).eq("id", salvo.id).select().single());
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
    h("label", {}, "Glossário de nomes e termos", h("small", {}, "A IA vai usar sempre estes termos — deixa a tradução consistente."), f.glossario),
    h("label", {}, "Fonte da tradução", h("small", {}, "As fontes ficam guardadas no site; outras podem vir do Google Fonts (ex.: Google: Roboto)."), f.fonte),
    h("label", {}, "Capa", f.capa),
    btn,
  );
  return form;
}

async function telaObras() {
  tela(h("div", { class: "carregando" }, "Carregando obras…"));
  const obras = checar(await sb.from("obras").select("*, capitulos(count)").order("created_at", { ascending: false }));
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
  const lista = paths.filter(Boolean);
  for (let i = 0; i < lista.length; i += 100) await sb.storage.from(BUCKET).remove(lista.slice(i, i + 100));
}

async function telaObra(id) {
  tela(h("div", { class: "carregando" }, "Carregando…"));
  const obra = checar(await sb.from("obras").select("*").eq("id", id).single());
  const caps = checar(await sb.from("capitulos").select("*, paginas(status)").eq("obra_id", id).order("numero", { ascending: false }));
  const area = h("div", {});

  const btnEditar = h("button", { class: "btn" }, "Editar");
  btnEditar.onclick = () => area.replaceChildren(formObra(obra, () => telaObra(id)));
  const btnApagar = h("button", { class: "btn perigo" }, "Apagar obra");
  btnApagar.onclick = async () => {
    if (!confirm(`Apagar "${obra.titulo}" com todos os capítulos e imagens? Não dá para desfazer.`)) return;
    const fim = botaoCarregando(btnApagar, "Apagando…");
    try {
      const pgs = checar(await sb.from("paginas").select("original_path, traduzida_path, capitulos!inner(obra_id)").eq("capitulos.obra_id", id));
      await apagarArquivos([obra.capa_path, ...pgs.flatMap((p) => [p.original_path, p.traduzida_path])]);
      checar(await sb.from("obras").delete().eq("id", id));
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
        h("div", { class: "linha" }, btnImportar, btnCap, btnTraduzirTudo, btnRevisarObra, btnEditar, btnApagar),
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
            h("small", {}, `${prontas}/${total} páginas traduzidas${atencao ? ` · ⚠ ${atencao} para conferir` : ""}`));
        }))
      : h("p", { class: "vazio" }, "Nenhum capítulo. Use “📦 Importar CBZ/ZIP” ou “+ Novo capítulo”."),
    area,
  );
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
  if (linhas.length) checar(await sb.from("paginas").insert(linhas));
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
        const cap = checar(await sb.from("capitulos").insert({ obra_id: obra.id, numero: Number(num.value), titulo: titulo.value.trim() || null }).select().single());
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

async function traduzirESalvar(pagina, obra, modelo) {
  const r = await chamar("traduzir", { pagina_id: pagina.id, modelo });
  const img = await carregarImagem(pagina.original_path);
  // ajusta as caixas às letras reais da imagem (a IA erra as posições)
  const baloes = refinarBaloes(img, r.baloes || []);
  const salvo = await salvarImagemTraduzida({ ...pagina, baloes }, obra, { img });
  URL.revokeObjectURL(img.src);
  return { ...r, baloes, relatorio: salvo.relatorio };
}

// Gera a imagem final, guarda no armazenamento e atualiza a página no banco.
async function salvarImagemTraduzida(pagina, obra, { img: imgPronta, status, revisao } = {}) {
  const img = imgPronta || await carregarImagem(pagina.original_path);
  const canvas = await renderizar(img, pagina.baloes || [], { maiusculas: !!pagina.maiusculas, fontePadrao: obra?.fonte });
  if (!imgPronta) URL.revokeObjectURL(img.src);
  const blob = await canvasParaBlob(canvas);
  const path = `${usuario.id}/${obra.id}/${pagina.capitulo_id}/traduzidas/${String(pagina.ordem).padStart(3, "0")}-${pagina.id.slice(0, 8)}-${Date.now().toString(36)}.jpg`;
  checar(await sb.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: "image/jpeg" }));
  const dados = { traduzida_path: path, status: status || "salva", baloes: pagina.baloes, updated_at: new Date().toISOString() };
  if (revisao !== undefined) dados.revisao = revisao;
  checar(await sb.from("paginas").update(dados).eq("id", pagina.id));
  if (pagina.traduzida_path && pagina.traduzida_path !== path) {
    sb.storage.from(BUCKET).remove([pagina.traduzida_path]).catch(() => {});
    cacheUrl.delete(pagina.traduzida_path);
  }
  pagina.traduzida_path = path;
  return { path, relatorio: canvas.relatorio || [] };
}

// Problemas que o próprio site consegue ver, sem IA.
function problemasLocais(relatorio, baloes) {
  const lista = [];
  relatorio.forEach((r) => {
    const b = baloes[r.indice];
    if (!b) return;
    if (r.vazio && b.original) lista.push({ balao: r.indice, tipo: "vazio", descricao: "Balão sem tradução." });
    if (r.restos) lista.push({ balao: r.indice, tipo: "sobrou_original", descricao: "Pode ter sobrado texto original perto deste balão." });
    if (!r.coube) lista.push({ balao: r.indice, tipo: "layout", descricao: `O texto não coube no balão (fonte no mínimo: ${r.tamanho}px). Encurte o texto ou aumente a caixa.` });
  });
  return lista;
}

// Revisão completa de uma página: confere localmente + IA compara original x traduzida,
// aplica correções automáticas, redesenha e salva. Resultado: "revisada" ou "atencao".
async function revisarPagina(pagina, obra, modelo, aoPasso) {
  if (!pagina.baloes?.length && !PRONTAS.includes(pagina.status)) throw new Error("Traduza a página antes de revisar.");
  const img = await carregarImagem(pagina.original_path);
  try {
    let baloes = (pagina.baloes || []).map((b) => ({ ...b }));
    aoPasso?.("conferindo");
    // 1) desenha e salva a versão atual (garante que a IA veja o resultado de verdade)
    let salvo = await salvarImagemTraduzida({ ...pagina, baloes }, obra, { img });
    // 2) correção automática do que dá para ver sem IA: sobra de texto -> amplia a área de limpeza
    let mudou = false;
    for (const r of salvo.relatorio) {
      const b = baloes[r.indice];
      if (r.restos && b && modoLimpeza(b) === "auto") { ampliarLimpeza(b); mudou = true; }
    }
    if (mudou) salvo = await salvarImagemTraduzida({ ...pagina, baloes }, obra, { img });
    // 3) revisão da IA
    aoPasso?.("IA revisando");
    const r = await chamar("revisar", { pagina_id: pagina.id, modelo });
    const aplicados = [];
    for (const p of r.problemas || []) {
      const b = p.balao != null ? baloes[p.balao] : null;
      if (p.tipo === "traducao" && b && p.correcao) { b.traducao = p.correcao; aplicados.push(p); }
      else if (p.tipo === "sobrou_original" && b) {
        if (b.ampliado >= 2 || modoLimpeza(b) !== "auto") b.limpeza = "caixa"; else ampliarLimpeza(b);
        aplicados.push(p);
      }
    }
    if (r.faltando?.length) {
      baloes = baloes.concat(refinarBaloes(img, r.faltando));
      aplicados.push(...r.faltando.map(() => ({ tipo: "faltando", descricao: "Texto que faltava foi adicionado." })));
    }
    if (aplicados.length) {
      aoPasso?.("corrigindo");
      salvo = await salvarImagemTraduzida({ ...pagina, baloes }, obra, { img });
    }
    const locais = problemasLocais(salvo.relatorio, baloes);
    const pendentes = [...locais, ...(r.problemas || []).filter((p) => !aplicados.includes(p))];
    const revisao = { quando: new Date().toISOString(), nota: r.nota, modelo: r.modelo, corrigidos: aplicados, pendentes };
    const status = pendentes.length ? "atencao" : "revisada";
    checar(await sb.from("paginas").update({ status, revisao }).eq("id", pagina.id));
    Object.assign(pagina, { baloes, status, revisao });
    return { status, revisao };
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

function ampliarLimpeza(b) {
  const tx = b.tw ? b.tx : b.x, ty = b.tw ? b.ty : b.y, tw = b.tw || b.w, th = b.th || b.h;
  const fx = tw * 0.2, fy = th * 0.25;
  b.tx = Math.max(0, tx - fx); b.ty = Math.max(0, ty - fy);
  b.tw = Math.min(100 - b.tx, tw + fx * 2); b.th = Math.min(100 - b.ty, th + fy * 2);
  b.ampliado = (b.ampliado || 0) + 1;
}

async function telaCapitulo(id) {
  tela(h("div", { class: "carregando" }, "Carregando…"));
  const cap = checar(await sb.from("capitulos").select("*, obras(*)").eq("id", id).single());
  const obra = cap.obras;
  let paginas = checar(await sb.from("paginas").select("*").eq("capitulo_id", id).order("ordem"));

  const modelo = seletorModelo(config.modelo);
  const refazer = h("input", { type: "checkbox" });
  const btnTudo = h("button", { class: "btn primario" }, "Traduzir tudo e salvar");
  const progresso = h("div", { class: "progresso", hidden: true }, h("span", { class: "barra" }, h("i", {})), h("small", {}));
  const grade = h("div", { class: "grade-paginas" });

  const desenhar = () => grade.replaceChildren(...paginas.map((p) =>
    h("a", { class: `pagina st-${p.status}`, href: `#/pagina/${p.id}`, title: p.erro || (p.revisao?.pendentes || []).map((x) => x.descricao).join("\n") },
      imgAssinada(p.traduzida_path || p.original_path),
      h("span", { class: "num" }, p.ordem),
      h("span", { class: "status" }, STATUS[p.status] || p.status))));
  desenhar();

  const revisarDepois = h("input", { type: "checkbox" });
  const btnRevisar = h("button", { class: "btn" }, "🔍 Revisar tudo");
  const atualizarProgresso = (frac, texto) => { progresso.hidden = false; $("i", progresso).style.width = `${frac * 100}%`; $("small", progresso).textContent = texto; };
  const recarregar = async () => { paginas = checar(await sb.from("paginas").select("*").eq("capitulo_id", id).order("ordem")); desenhar(); };
  const travar = (sim) => { btnTudo.disabled = sim; btnRevisar.disabled = sim; };

  btnTudo.onclick = async () => {
    const fila = paginas.filter((p) => refazer.checked || !PRONTAS.includes(p.status));
    if (!fila.length) return aviso("Todas as páginas já estão traduzidas. Marque “refazer” para traduzir de novo.");
    travar(true);
    const r = await traduzirLote(fila, obra, modelo.value, (f, t, e) => { atualizarProgresso(f / t, `${f}/${t} páginas${e ? ` · ${e} com erro` : ""}`); recarregar(); }, { revisar: revisarDepois.checked, refazer: refazer.checked });
    await recarregar();
    travar(false);
    if (r.parado) aviso(r.parado, "erro");
    else aviso(r.erros ? `Concluído com ${r.erros} erro(s). Abra as páginas marcadas para ver.` : "Capítulo traduzido e salvo!", r.erros ? "erro" : "");
  };

  btnRevisar.onclick = async () => {
    const fila = paginas.filter((p) => PRONTAS.includes(p.status) || p.status === "traduzida");
    if (!fila.length) return aviso("Nenhuma página traduzida para revisar.");
    travar(true);
    const r = await revisarLote(fila, obra, modelo.value, (f, t, e) => { atualizarProgresso(f / t, `Revisando ${f}/${t}${e ? ` · ${e} com erro` : ""}`); recarregar(); });
    await recarregar();
    travar(false);
    const atencao = paginas.filter((p) => p.status === "atencao").length;
    if (r.parado) aviso(r.parado, "erro");
    else aviso(atencao ? `Revisão feita: ${atencao} página(s) precisam da sua olhada (marcadas com ⚠).` : "Revisão feita: tudo certo!", atencao ? "erro" : "");
  };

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

  const btnApagar = h("button", { class: "btn perigo" }, "Apagar capítulo");
  btnApagar.onclick = async () => {
    if (!confirm(`Apagar o capítulo ${Number(cap.numero)} e suas imagens?`)) return;
    await apagarArquivos(paginas.flatMap((p) => [p.original_path, p.traduzida_path]));
    checar(await sb.from("capitulos").delete().eq("id", id));
    location.hash = `#/obra/${obra.id}`;
  };

  tela(
    h("p", { class: "trilha" }, h("a", { href: "#/obras" }, "Obras"), " › ", h("a", { href: `#/obra/${obra.id}` }, obra.titulo), " › ", `Cap. ${Number(cap.numero)}`),
    h("div", { class: "cabecalho" },
      h("h1", {}, `Capítulo ${Number(cap.numero)}`, cap.titulo ? h("small", {}, " " + cap.titulo) : ""),
      h("a", { class: "btn", href: `#/ler/${id}` }, "📖 Ler")),
    h("section", { class: "cartao barra-acoes" },
      h("label", { class: "inline" }, "Modelo", modelo),
      h("label", { class: "inline check" }, refazer, "refazer as já traduzidas"),
      h("label", { class: "inline check" }, revisarDepois, "revisar depois de traduzir"),
      btnTudo,
      btnRevisar,
      progresso,
    ),
    grade,
    h("div", { class: "linha fim" }, btnMais, maisPaginas, btnApagar),
  );
}

// ---------- editor de página (mostra exatamente o resultado final) ----------
async function telaPagina(id) {
  tela(h("div", { class: "carregando" }, "Abrindo página…"));
  const pagina = checar(await sb.from("paginas").select("*, capitulos(id, numero, obras(*))").eq("id", id).single());
  const cap = pagina.capitulos, obra = cap.obras;
  const vizinhas = checar(await sb.from("paginas").select("id, ordem").eq("capitulo_id", cap.id).order("ordem"));
  const idx = vizinhas.findIndex((v) => v.id === id);
  const ant = vizinhas[idx - 1], prox = vizinhas[idx + 1];
  const imgOriginal = await carregarImagem(pagina.original_path);

  let baloes = (pagina.baloes || []).map((b) => ({ ...b }));
  let selecionado = null, alterado = false, verOriginal = false, relatorio = [];

  const previa = h("canvas", { class: "previa" });
  const camada = h("div", { class: "camada" });
  const palco = h("div", { class: "palco" }, previa, camada);
  const lista = h("div", { class: "lista-baloes" });
  const caixaRevisao = h("div", { class: "revisao" });
  const maiusculas = h("input", { type: "checkbox" });
  const btnSalvar = h("button", { class: "btn sucesso" }, "💾 Salvar");
  const etiqueta = h("span", { class: `etiqueta st-${pagina.status}` }, STATUS[pagina.status] || pagina.status);

  function marcar() { alterado = true; btnSalvar.classList.add("pulsar"); }

  // ----- prévia (o mesmo desenho que vai para a imagem final) -----
  let pedido = 0, timer = null;
  async function redesenhar() {
    const meu = ++pedido;
    const c = verOriginal ? null : await renderizar(imgOriginal, baloes, { maiusculas: maiusculas.checked, fontePadrao: obra.fonte });
    if (meu !== pedido) return;
    const W = imgOriginal.naturalWidth, H = imgOriginal.naturalHeight;
    if (previa.width !== W || previa.height !== H) { previa.width = W; previa.height = H; }
    const ctx = previa.getContext("2d");
    if (c) { ctx.drawImage(c, 0, 0); relatorio = c.relatorio || []; }
    else ctx.drawImage(imgOriginal, 0, 0);
    marcarProblemas();
  }
  const agendar = (ms = 180) => { clearTimeout(timer); timer = setTimeout(redesenhar, ms); };

  function marcarProblemas() {
    camada.querySelectorAll(".balao").forEach((d, i) => {
      const r = relatorio[i];
      d.classList.toggle("problema", !!r && (!r.coube || r.restos > 0));
      d.title = r ? [r.restos ? "pode ter sobrado texto original" : "", !r.coube ? "o texto não coube" : ""].filter(Boolean).join(" · ") : "";
    });
    lista.querySelectorAll(".item").forEach((d, i) => {
      const r = relatorio[i];
      const aviso2 = d.querySelector(".aviso-item");
      if (!aviso2) return;
      aviso2.textContent = r ? [r.restos ? "⚠ pode ter sobrado texto original" : "", !r.coube ? `⚠ não coube (fonte ${r.tamanho}px)` : ""].filter(Boolean).join(" · ") : "";
    });
  }

  // ----- caixas arrastáveis -----
  function desenharCamada() {
    camada.replaceChildren(...baloes.map((b, i) => {
      const div = h("div", {
        class: `balao ${selecionado === i ? "sel" : ""}`,
        style: `left:${b.x}%;top:${b.y}%;width:${b.w}%;height:${b.h}%`,
      }, h("span", { class: "alca" }), h("span", { class: "n" }, i + 1));
      arrastar(div, b, i);
      return div;
    }));
    camada.hidden = verOriginal;
    marcarProblemas();
  }

  function arrastar(div, b, i) {
    div.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      selecionar(i);
      const redim = ev.target.classList.contains("alca");
      const rect = camada.getBoundingClientRect();
      const x0 = ev.clientX, y0 = ev.clientY, b0 = { ...b };
      div.setPointerCapture(ev.pointerId);
      const mover = (e) => {
        const dx = ((e.clientX - x0) / rect.width) * 100, dy = ((e.clientY - y0) / rect.height) * 100;
        if (redim) { b.w = Math.max(2, Math.min(100 - b.x, b0.w + dx)); b.h = Math.max(1, Math.min(100 - b.y, b0.h + dy)); }
        else { b.x = Math.max(0, Math.min(100 - b.w, b0.x + dx)); b.y = Math.max(0, Math.min(100 - b.h, b0.y + dy)); }
        Object.assign(div.style, { left: b.x + "%", top: b.y + "%", width: b.w + "%", height: b.h + "%" });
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

  // ----- lista de balões -----
  function desenharLista() {
    if (!baloes.length) {
      lista.replaceChildren(h("p", { class: "vazio" }, pagina.status === "erro" ? `Erro: ${pagina.erro}` : "Ainda sem tradução. Toque em “Traduzir com IA”."));
      return;
    }
    lista.replaceChildren(...baloes.map((b, i) => {
      const area = h("textarea", { rows: 2 }, b.traducao);
      area.oninput = () => { b.traducao = area.value; marcar(); agendar(); };
      const tipo = h("select", {}, TIPOS_BALAO.map((t) => h("option", { value: t, selected: (b.tipo || "fala") === t }, t)));
      tipo.onchange = () => { b.tipo = tipo.value; marcar(); agendar(0); };
      const limpeza = h("select", {}, Object.entries(MODOS_LIMPEZA).map(([v, t]) => h("option", { value: v, selected: modoLimpeza(b) === v }, t)));
      limpeza.onchange = () => { b.limpeza = limpeza.value; marcar(); agendar(0); };
      const fonte = seletorFonte(b.fonte || "", `Fonte padrão (${fonteDoBalao({ ...b, fonte: null }, obra.fonte).replace("TDO ", "")})`);
      fonte.aoMudar(() => { b.fonte = fonte.valor() || null; marcar(); agendar(0); });
      const escala = h("input", { type: "range", min: 0.5, max: 1.8, step: 0.05, value: b.escala || 1 });
      escala.oninput = () => { b.escala = Number(escala.value); marcar(); agendar(); };
      const cor = h("select", {}, [["", "cor automática"], ["#111111", "texto escuro"], ["#ffffff", "texto claro"]].map(([v, t]) => h("option", { value: v, selected: (b.cor_texto || "") === v }, t)));
      cor.onchange = () => { b.cor_texto = cor.value || null; marcar(); agendar(0); };
      const del = h("button", { class: "link perigo", type: "button" }, "remover");
      del.onclick = () => { baloes.splice(i, 1); selecionado = null; marcar(); desenharCamada(); desenharLista(); agendar(0); };
      return h("div", { class: `item ${selecionado === i ? "sel" : ""}`, onclick: () => selecionar(i) },
        h("div", { class: "item-topo" }, h("b", {}, i + 1), tipo, del),
        b.original && h("p", { class: "orig" }, b.original),
        area,
        h("div", { class: "item-opcoes" }, limpeza, cor, h("label", { class: "check" }, "tamanho", escala)),
        fonte,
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
    if (baloes.length && !confirm("Substituir a tradução atual por uma nova?")) return;
    const fim = botaoCarregando(btnIA, "Traduzindo… (pode levar ~30 s)");
    try {
      const r = await chamar("traduzir", { pagina_id: id, modelo: modelo.value });
      baloes = refinarBaloes(imgOriginal, r.baloes || []);
      pagina.status = "traduzida";
      marcar(); desenharCamada(); desenharLista(); await redesenhar();
      aviso(`${baloes.length} texto(s) traduzido(s) com ${r.modelo}. Confira e salve.`);
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  const btnNovo = h("button", { class: "btn" }, "+ Balão");
  btnNovo.onclick = () => {
    baloes.push({ x: 35, y: 10, w: 30, h: 8, tipo: "fala", limpeza: "nenhuma", original: "", traducao: "Texto" });
    selecionado = baloes.length - 1; marcar(); desenharCamada(); desenharLista(); agendar(0);
  };

  async function salvar() {
    const r = await salvarImagemTraduzida({ ...pagina, baloes, maiusculas: maiusculas.checked }, obra, { img: imgOriginal, status: "salva", revisao: null });
    pagina.baloes = baloes; pagina.status = "salva"; pagina.revisao = null;
    alterado = false; btnSalvar.classList.remove("pulsar");
    mostrarRevisao(null);
    return r;
  }
  btnSalvar.onclick = async () => {
    const fim = botaoCarregando(btnSalvar, "Salvando…");
    try {
      const r = await salvar();
      const probs = problemasLocais(r.relatorio, baloes);
      aviso(probs.length ? `Salvo, mas ${probs.length} balão(ões) com aviso — veja os marcados em vermelho.` : "Página salva!", probs.length ? "erro" : "");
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
      alterado = false; btnSalvar.classList.remove("pulsar");
      desenharCamada(); desenharLista(); await redesenhar();
      mostrarRevisao(r.revisao);
      aviso(r.status === "revisada" ? "Revisão: tudo certo!" : "Revisão feita — confira os pontos marcados.", r.status === "revisada" ? "" : "erro");
    } catch (e) { aviso(e.message, "erro"); }
    fim();
  };

  const btnVer = h("button", { class: "btn" }, "👁 Original");
  btnVer.onclick = () => {
    verOriginal = !verOriginal;
    btnVer.textContent = verOriginal ? "✏️ Tradução" : "👁 Original";
    camada.hidden = verOriginal;
    redesenhar();
  };

  const btnBaixar = h("button", { class: "btn" }, "⬇ Baixar");
  btnBaixar.onclick = async () => {
    const c = await renderizar(imgOriginal, baloes, { maiusculas: maiusculas.checked, fontePadrao: obra.fonte });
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
        palco,
        h("p", { class: "dica" }, "Você vê o resultado final. Arraste a caixa para mover o texto; puxe o canto amarelo para mudar o tamanho. Caixa vermelha = algo para conferir.")),
      h("aside", { class: "editor-lado cartao" },
        h("label", {}, "Modelo de IA", modelo),
        h("div", { class: "linha" }, btnIA, btnNovo),
        h("label", { class: "check" }, maiusculas, "Texto em MAIÚSCULAS"),
        caixaRevisao,
        lista,
        h("div", { class: "linha fixo" }, btnSalvar, btnRevisar, btnVer, btnBaixar)),
    ),
  );
  desenharCamada();
  desenharLista();
  mostrarRevisao(pagina.revisao);
  await redesenhar();
}

// ---------- tradução em lote ----------
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// Traduz e salva páginas (2 por vez). Para tudo se a chave for inválida ou o crédito acabar.
const ERRO_FATAL = /OpenAI \(401\)|quota|billing|Conecte sua conta|limite de uso do seu plano|expirou/i;

// Traduz e salva páginas (2 por vez). Para tudo se a conta/chave falhar ou o limite acabar.
async function traduzirLote(paginas, obra, modelo, aoProgresso, { revisar = false, refazer = false } = {}) {
  const tarefas = [...paginas];
  let feitas = 0, erros = 0, parado = null;
  const trabalhador = async () => {
    while (tarefas.length && !parado) {
      const p = tarefas.shift();
      for (let tentativa = 0; tentativa < 3; tentativa++) {
        try {
          if (!refazer && p.status === "traduzida" && p.baloes?.length) await salvarImagemTraduzida(p, obra);
          else Object.assign(p, { baloes: (await traduzirESalvar(p, obra, modelo)).baloes });
          if (revisar) await revisarPagina(p, obra, modelo);
          break;
        } catch (e) {
          const msg = e.message || "";
          if (ERRO_FATAL.test(msg)) { parado = msg; erros++; break; }
          if (/OpenAI \(429\)|OpenAI \(5\d\d\)/.test(msg) && tentativa < 2) { await espera(15000 * (tentativa + 1)); continue; }
          erros++; break;
        }
      }
      feitas++;
      aoProgresso?.(feitas, paginas.length, erros);
    }
  };
  await Promise.all([trabalhador(), trabalhador()]);
  return { feitas, erros, parado };
}

async function revisarLote(paginas, obra, modelo, aoProgresso) {
  const tarefas = [...paginas];
  let feitas = 0, erros = 0, parado = null;
  const trabalhador = async () => {
    while (tarefas.length && !parado) {
      const p = tarefas.shift();
      for (let tentativa = 0; tentativa < 3; tentativa++) {
        try {
          if (!p.baloes?.length) { p.status === "traduzida" || erros++; break; }
          await revisarPagina(p, obra, modelo);
          break;
        } catch (e) {
          const msg = e.message || "";
          if (ERRO_FATAL.test(msg)) { parado = msg; erros++; break; }
          if (/OpenAI \(429\)|OpenAI \(5\d\d\)/.test(msg) && tentativa < 2) { await espera(15000 * (tentativa + 1)); continue; }
          erros++; break;
        }
      }
      feitas++;
      aoProgresso?.(feitas, paginas.length, erros);
    }
  };
  await Promise.all([trabalhador(), trabalhador()]);
  return { feitas, erros, parado };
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
  const btn = h("button", { class: "btn primario" }, "Começar");
  const prog = barraProgresso();
  prog.hidden = true;
  btn.onclick = async () => {
    btn.disabled = true; prog.hidden = false;
    const caps = checar(await sb.from("capitulos").select("id, numero").eq("obra_id", obra.id).order("numero"));
    let total = 0, feitasTotal = 0, errosTotal = 0;
    const porCap = [];
    for (const c of caps) {
      let pgs = checar(await sb.from("paginas").select("*").eq("capitulo_id", c.id).order("ordem"));
      pgs = modo === "traduzir"
        ? pgs.filter((p) => !PRONTAS.includes(p.status))
        : pgs.filter((p) => ["salva", "atencao", "traduzida"].includes(p.status) || (extra.checked && p.status === "revisada"));
      if (pgs.length) { porCap.push([c, pgs]); total += pgs.length; }
    }
    if (!total) { aviso(modo === "traduzir" ? "Nada pendente para traduzir." : "Nada para revisar."); btn.disabled = false; return; }
    for (const [c, pgs] of porCap) {
      const prog1 = (f, t, e) => prog.definir((feitasTotal + f) / total, `Cap. ${Number(c.numero)} — ${feitasTotal + f}/${total} páginas${errosTotal + e ? ` · ${errosTotal + e} erro(s)` : ""}`);
      const r = modo === "traduzir"
        ? await traduzirLote(pgs, obra, modelo.value, prog1, { revisar: extra.checked })
        : await revisarLote(pgs, obra, modelo.value, prog1);
      feitasTotal += r.feitas; errosTotal += r.erros;
      if (r.parado) { aviso(r.parado, "erro"); break; }
    }
    aviso(errosTotal ? `Terminou com ${errosTotal} erro(s).` : (modo === "traduzir" ? "Obra traduzida!" : "Revisão da obra concluída!"), errosTotal ? "erro" : "");
    telaObra(obra.id);
  };
  return h("section", { class: "cartao form" },
    h("h2", {}, modo === "traduzir" ? "Traduzir todos os capítulos" : "Revisar a obra inteira"),
    h("p", { class: "sub" }, modo === "traduzir"
      ? "Traduz e salva todas as páginas ainda não salvas, capítulo por capítulo, em ordem. Deixe esta tela aberta até terminar."
      : "A IA compara cada página original com a traduzida, corrige o que achar (texto que sobrou, tradução ruim, texto faltando) e marca com ⚠ o que precisar da sua olhada."),
    h("label", {}, "Modelo", modelo),
    h("label", { class: "check" }, extra, modo === "traduzir" ? "revisar cada página depois de traduzir (mais lento, gasta o dobro)" : "revisar de novo as já revisadas"),
    btn, prog);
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
        const cap = checar(await sb.from("capitulos").insert({ obra_id: obra.id, numero: Number(c.numero), titulo: c.titulo || null }).select().single());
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
        const paginas = checar(await sb.from("paginas").insert(linhas).select());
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
      const r = await sb.from("obras").select("id, titulo").eq("fonte_url", dados.fonte_url).maybeSingle();
      existente = r.data;
    }
    const btnCriar = h("button", { class: "btn primario" }, "Criar obra");
    btnCriar.onclick = async () => {
      const fim = botaoCarregando(btnCriar, "Criando…");
      try {
        const obra = checar(await sb.from("obras").insert({ ...dados, idioma_destino: config.idioma_destino }).select().single());
        // tenta guardar uma cópia da capa (se o site permitir)
        if (dados.capa_url) {
          try {
            const r = await fetch(dados.capa_url, { referrerPolicy: "no-referrer" });
            if (r.ok) {
              const b = await r.blob();
              const path = `${usuario.id}/${obra.id}/capa.${(b.type.split("/")[1] || "jpg").replace("jpeg", "jpg")}`;
              await sb.storage.from(BUCKET).upload(path, b, { upsert: true, contentType: b.type });
              await sb.from("obras").update({ capa_path: path }).eq("id", obra.id);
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
  const cap = checar(await sb.from("capitulos").select("*, obras(id, titulo)").eq("id", id).single());
  const paginas = checar(await sb.from("paginas").select("*").eq("capitulo_id", id).order("ordem"));
  const caps = checar(await sb.from("capitulos").select("id, numero").eq("obra_id", cap.obra_id).order("numero"));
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
async function telaConexao() {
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
        sb.from("configuracoes").upsert({ user_id: usuario.id, modelo: novo, updated_at: new Date().toISOString() }).select().single()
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
        config = checar(await sb.from("configuracoes").upsert(dados).select().single());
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

  tela(h("h1", {}, "Conexão com a IA"),
    h("div", { class: "grade-conexao" },
      h("div", { class: "coluna" }, cartaoGpt, cartaoChave, escolha),
      formModelo));
}

// ---------- rotas ----------
async function rotear() {
  if (!usuario) return telaLogin();
  $("#topo").hidden = false;
  const [, rota, id] = (location.hash || "#/obras").replace(/^#\//, "/").split("/");
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("ativo", a.dataset.nav === (rota === "conexao" ? "conexao" : "obras")));
  window.onresize = null;
  try {
    if (rota === "importar") await telaImportar(id);
    else if (rota === "obra" && id) await telaObra(id);
    else if (rota === "capitulo" && id) await telaCapitulo(id);
    else if (rota === "pagina" && id) await telaPagina(id);
    else if (rota === "ler" && id) await telaLeitor(id);
    else if (rota === "conexao") await telaConexao();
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
      rotear();
    }, 0);
  }
});
