// Função do servidor: conexão com a OpenAI (chave de API ou conta do ChatGPT) e tradução das páginas.
// Ações (POST JSON { acao, ... }):
//   cadastrar        { email, senha }
//   status                                   -> { conectado, provedor, chave:{final}, chatgpt:{email} }
//   salvar_chave     { chave } / remover_chave
//   chatgpt_iniciar                          -> { url }   (link de login do ChatGPT)
//   chatgpt_concluir { retorno }             -> conecta usando o endereço colado
//   chatgpt_desconectar
//   usar_provedor    { provedor: "api"|"chatgpt" }
//   listar_modelos                           -> { modelos, recomendados }
//   traduzir         { pagina_id, modelo?, idioma_destino? }
import { createClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-token, x-capitulo, x-ordem",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const OPENAI = "https://api.openai.com/v1";
const AUTH = "https://auth.openai.com";
const REDIRECT = "http://127.0.0.1:1455/auth/callback";
const NOME_APP = "Tradutor de Obras";
const JWKS = createRemoteJWKSet(new URL(`${AUTH}/.well-known/jwks.json`));

// ---------- utilidades ----------
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const aleatorio = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function desafioPKCE(verifier: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(hash));
}

async function lerResposta(r: Response) {
  const texto = await r.text();
  try { return JSON.parse(texto); } catch { return { raw: texto }; }
}

async function openaiJson(token: string, caminho: string, init: RequestInit = {}) {
  const r = await fetch(OPENAI + caminho, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const dados = await lerResposta(r);
  if (!r.ok) throw new Error(`OpenAI (${r.status}): ${dados?.error?.message || dados?.raw || r.statusText}`);
  return dados;
}

async function postForm(url: string, campos: Record<string, string>) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(campos),
  });
  return { ok: r.ok, status: r.status, dados: await lerResposta(r) };
}

// ---------- chave de API ----------
async function chaveDo(userId: string) {
  const { data } = await admin.from("chaves_api").select("openai_key").eq("user_id", userId).maybeSingle();
  return data?.openai_key as string | undefined;
}

// ---------- conta do ChatGPT (Sign in with ChatGPT) ----------
async function credDo(userId: string) {
  const { data } = await admin.from("credenciais_chatgpt").select("*").eq("user_id", userId).maybeSingle();
  return data as any;
}

async function hostIdDo(userId: string) {
  const c = await credDo(userId);
  if (c?.ext_agent_host_id) return c.ext_agent_host_id as string;
  const id = `urn:uuid:${crypto.randomUUID()}`;
  await admin.from("credenciais_chatgpt").insert({ user_id: userId, ext_agent_host_id: id });
  return id;
}

async function salvarTokens(userId: string, t: any, extra: Record<string, unknown> = {}) {
  const agora = new Date();
  const dados: Record<string, unknown> = {
    access_token: t.access_token,
    expires_at: new Date(agora.getTime() + (Number(t.expires_in) || 3600) * 1000).toISOString(),
    scopes: t.scope ?? undefined,
    saved_at: agora.toISOString(),
    updated_at: agora.toISOString(),
    ...extra,
  };
  if (t.refresh_token) dados.refresh_token = t.refresh_token;
  if (t.id_token) dados.id_token = t.id_token;
  for (const k of Object.keys(dados)) if (dados[k] === undefined) delete dados[k];
  await admin.from("credenciais_chatgpt").update(dados).eq("user_id", userId);
}

// Devolve um access token válido, renovando se faltar pouco para vencer.
async function tokenChatGPT(userId: string, forcar = false): Promise<string> {
  let c = await credDo(userId);
  if (!c?.access_token || !c?.refresh_token || !c?.client_id) throw new Error("Conecte sua conta do ChatGPT na aba Conexão IA.");
  const vence = c.expires_at ? new Date(c.expires_at).getTime() : 0;
  if (!forcar && vence - Date.now() > 5 * 60 * 1000) return c.access_token;

  const r = await postForm(`${AUTH}/api/accounts/oauth/token`, {
    grant_type: "refresh_token",
    client_id: c.client_id,
    refresh_token: c.refresh_token,
    resource: `${OPENAI}`,
  });
  if (!r.ok) {
    // outra tradução pode ter renovado ao mesmo tempo: relê antes de desistir
    const atual = await credDo(userId);
    if (atual?.refresh_token && atual.refresh_token !== c.refresh_token && atual.access_token) return atual.access_token;
    if (r.dados?.error === "invalid_grant") {
      await admin.from("credenciais_chatgpt").update({ access_token: null, refresh_token: null, expires_at: null }).eq("user_id", userId);
      throw new Error("A conexão com o ChatGPT expirou. Entre de novo na aba Conexão IA.");
    }
    throw new Error(`Não consegui renovar o acesso ao ChatGPT (${r.status}): ${r.dados?.error_description || r.dados?.error || ""}`);
  }
  // só grava se ninguém renovou antes (o refresh token muda a cada renovação)
  const { data: gravado } = await admin.from("credenciais_chatgpt")
    .update({
      access_token: r.dados.access_token,
      refresh_token: r.dados.refresh_token || c.refresh_token,
      expires_at: new Date(Date.now() + (Number(r.dados.expires_in) || 3600) * 1000).toISOString(),
      scopes: r.dados.scope || c.scopes,
      saved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", userId).eq("refresh_token", c.refresh_token).select("access_token");
  if (!gravado?.length) { c = await credDo(userId); return c.access_token; }
  return r.dados.access_token;
}

// Chamada à Responses API com streaming (obrigatório para o plano do ChatGPT).
async function responsesStream(token: string, corpo: Record<string, unknown>) {
  const r = await fetch(`${OPENAI}/responses`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ ...corpo, store: false, stream: true }),
  });
  if (!r.ok || !r.body) {
    const d = await lerResposta(r);
    throw new Error(`OpenAI (${r.status}): ${d?.error?.message || d?.raw || r.statusText}`);
  }
  const leitor = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "", texto = "", concluido = false, uso = null;
  while (true) {
    const { value, done } = await leitor.read();
    if (done) break;
    buffer += value;
    let i;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const bloco = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const dados = bloco.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
      if (!dados || dados === "[DONE]") continue;
      let ev: any;
      try { ev = JSON.parse(dados); } catch { continue; }
      if (ev.type === "response.output_text.delta") texto += ev.delta || "";
      else if (ev.type === "response.completed") { concluido = true; uso = ev.response?.usage || null; }
      else if (ev.type === "response.failed" || ev.type === "error") {
        const cod = ev.response?.error?.code || ev.error?.code || ev.code || "";
        const msg = ev.response?.error?.message || ev.error?.message || ev.message || "falha";
        if (/usage_limit|usage_unavailable/.test(cod)) throw new Error("ChatGPT: o limite de uso do seu plano acabou por agora. Tente mais tarde ou use a chave de API.");
        throw new Error(`OpenAI: ${msg}${cod ? ` (${cod})` : ""}`);
      } else if (ev.type === "response.incomplete") {
        throw new Error(`OpenAI: resposta incompleta (${ev.response?.incomplete_details?.reason || "motivo desconhecido"})`);
      }
    }
  }
  if (!concluido) throw new Error("OpenAI: a resposta terminou antes de concluir.");
  return { texto, uso };
}

// ---------- tradução ----------
const EXCLUIR = /(audio|realtime|tts|transcribe|whisper|dall-e|image|embedding|moderation|search|instruct|babbage|davinci|computer-use|codex)/i;
const RECOMENDADOS = ["gpt-5.1", "gpt-5", "gpt-4.1", "gpt-4o", "o3", "gpt-5-mini", "gpt-4.1-mini", "gpt-4o-mini", "o4-mini"];

function limitar(n: unknown, min = 0, max = 100) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function promptSistema(o: { tipo: string; origem: string; destino: string; titulo: string; glossario?: string; contexto?: string }) {
  const ordem = o.tipo === "manga"
    ? "Mangá japonês: a ordem de leitura é da direita para a esquerda, de cima para baixo."
    : "A ordem de leitura é de cima para baixo e da esquerda para a direita.";
  return `Você é um tradutor profissional de scanlation (mangá, manhwa, manhua, comics).
Obra: "${o.titulo}" (${o.tipo}). Idioma de origem: ${o.origem === "auto" ? "detecte automaticamente" : o.origem}. Traduza para: ${o.destino}.
${ordem}

Tarefa: encontre TODO texto da imagem (balões de fala, gritos, pensamentos, caixas de narração, placas e onomatopeias) e traduza.
Regras de tradução:
- Tradução natural e fluida, como uma scan de qualidade; mantenha o tom, a personalidade e as gírias de cada personagem.
- Não traduza literalmente; adapte expressões e piadas. Mantenha nomes próprios como estão (ou como no glossário).
- A tradução deve ter tamanho parecido com o original para caber no balão; prefira frases curtas.
- Onomatopeias: adapte para o idioma de destino de forma curta.
- Junte numa só entrada o texto que estiver dentro do mesmo balão/caixa.
${o.glossario ? `\nGlossário obrigatório (use exatamente estes termos):\n${o.glossario}\n` : ""}${o.contexto ? `\nContexto das páginas anteriores deste capítulo (para manter coerência):\n${o.contexto}\n` : ""}
Posições (MUITO IMPORTANTE, em PORCENTAGEM da largura e da altura da imagem, de 0 a 100, formato [x, y, largura, altura] com x,y no canto superior esquerdo):
- "texto": a menor caixa que contém TODAS as letras originais desse balão, incluindo pontuação, reticências e aspas. Na dúvida, um pouco maior.
- "area": o espaço livre DENTRO do balão/caixa onde a tradução pode ser escrita (o interior branco do balão ou da caixa de narração, sem a borda). Para onomatopeias e texto solto sobre o desenho, use a mesma caixa do texto.

Responda APENAS com JSON neste formato, sem nenhum texto antes ou depois:
{"baloes":[{"texto":[30.5,12.2,22,6],"area":[27,10,29,11],"tipo":"fala","original":"texto original","traducao":"texto traduzido"}]}
tipo pode ser: fala, grito, pensamento, narracao, placa, sfx. Ordene na ordem de leitura. Se não houver texto, responda {"baloes":[]}.`;
}

function promptRevisao(o: { destino: string; glossario?: string; baloes: any[] }) {
  return `Você é o revisor final de uma scanlation traduzida para ${o.destino}.
Você recebe DUAS imagens: a primeira é a página ORIGINAL, a segunda é a página TRADUZIDA (resultado final).
Lista numerada dos balões traduzidos (índice começa em 0):
${o.baloes.map((b, i) => `${i}. [${b.tipo || "fala"}] original: ${JSON.stringify(b.original || "")} | tradução: ${JSON.stringify(b.traducao || "")}`).join("\n")}
${o.glossario ? `\nGlossário obrigatório:\n${o.glossario}\n` : ""}
Verifique na imagem traduzida:
1. Texto ORIGINAL que ainda aparece (letras, pedaços de letras, pontuação) — tipo "sobrou_original".
2. Texto que existe na original mas não foi traduzido nem está na lista — tipo "faltando" (informe as caixas).
3. Tradução cortada, saindo do balão, pequena demais ou ilegível — tipo "layout".
4. Tradução errada, sem sentido, literal demais ou com erro de português — tipo "traducao" (dê a correção).

Responda APENAS com JSON:
{"ok":true|false,"nota":0-10,"problemas":[{"balao":0,"tipo":"traducao","descricao":"curta, em português","correcao":"novo texto (só para tipo traducao)"}],
 "faltando":[{"texto":[x,y,w,h],"area":[x,y,w,h],"tipo":"fala","original":"...","traducao":"..."}]}
Coordenadas em porcentagem da imagem (0-100). Se estiver tudo certo: {"ok":true,"nota":10,"problemas":[],"faltando":[]}.`;
}

function lerJson(conteudo: string) {
  try { return JSON.parse(conteudo); } catch {
    const m = conteudo.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("A IA não devolveu a resposta no formato esperado. Tente de novo ou troque o modelo.");
    return JSON.parse(m[0]);
  }
}

function caixa(v: any): number[] | null {
  if (Array.isArray(v) && v.length >= 4 && v.every((n: any) => Number.isFinite(Number(n)))) return v.slice(0, 4).map(Number);
  return null;
}

function normalizarBalao(b: any) {
  const t = caixa(b.texto) || (Number.isFinite(Number(b.x)) ? [b.x, b.y, b.w, b.h].map(Number) : null) || [10, 10, 20, 8];
  let a = caixa(b.area) || t;
  // área inválida ou que não encosta no texto: usa o texto
  if (a[2] < 1 || a[3] < 1 || a[0] > t[0] + t[2] || a[0] + a[2] < t[0] || a[1] > t[1] + t[3] || a[1] + a[3] < t[1]) a = t;
  const fx = (v: number[]) => {
    const x = limitar(v[0]), y = limitar(v[1]);
    return [x, y, limitar(v[2], 0.5, 100 - x), limitar(v[3], 0.5, 100 - y)];
  };
  const [tx, ty, tw, th] = fx(t), [x, y, w, h] = fx(a);
  const tipos = ["fala", "grito", "pensamento", "narracao", "placa", "sfx"];
  return {
    x, y, w, h, tx, ty, tw, th,
    tipo: tipos.includes(String(b.tipo)) ? String(b.tipo) : "fala",
    original: String(b.original || ""),
    traducao: String(b.traducao || ""),
  };
}

function lerBaloes(conteudo: string) {
  const parsed = lerJson(conteudo);
  return (Array.isArray(parsed.baloes) ? parsed.baloes : []).map(normalizarBalao);
}

async function provedorDo(userId: string) {
  const { data } = await admin.from("configuracoes").select("provedor").eq("user_id", userId).maybeSingle();
  const pref = data?.provedor || "api";
  const c = await credDo(userId);
  const temChatgpt = !!(c?.refresh_token);
  const temChave = !!(await chaveDo(userId));
  if (pref === "chatgpt" && temChatgpt) return "chatgpt";
  if (pref === "api" && temChave) return "api";
  return temChatgpt ? "chatgpt" : temChave ? "api" : null;
}

// Pergunta ao modelo (plano do ChatGPT ou chave de API) com texto + imagens. Devolve o texto da resposta.
async function perguntarModelo(userId: string, provedor: string, modelo: string, sistema: string, pedido: string, imagens: string[]) {
  if (provedor === "chatgpt") {
    const corpo = {
      model: modelo,
      instructions: sistema,
      input: [{ role: "user", content: [
        { type: "input_text", text: pedido },
        ...imagens.map((url) => ({ type: "input_image", image_url: url, detail: "high" })),
      ] }],
    };
    let tk = await tokenChatGPT(userId);
    try { return (await responsesStream(tk, corpo)).texto; }
    catch (err) {
      if (!/OpenAI \(401\)/.test((err as Error).message)) throw err;
      tk = await tokenChatGPT(userId, true);
      return (await responsesStream(tk, corpo)).texto;
    }
  }
  const chave = (await chaveDo(userId))!;
  const resposta = await openaiJson(chave, "/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: modelo,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: sistema },
        { role: "user", content: [
          { type: "text", text: pedido },
          ...imagens.map((url) => ({ type: "image_url", image_url: { url, detail: "high" } })),
        ] },
      ],
    }),
  });
  return resposta?.choices?.[0]?.message?.content || "{}";
}

// ---------- importação direta (botão no comix.to) ----------
async function sha256(txt: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function usuarioDoToken(tk: string | null) {
  if (!tk || tk.length < 20) return null;
  const { data } = await admin.from("tokens_importacao").select("user_id").eq("token_hash", await sha256(tk)).maybeSingle();
  return data?.user_id as string | null;
}
const TIPOS_OK = new Set(["manga", "manhwa", "manhua", "comic", "outro"]);
function limparObra(o: any) {
  const d: Record<string, unknown> = {
    titulo: String(o?.titulo || "").slice(0, 300),
    titulo_alternativo: o?.titulo_alternativo ? String(o.titulo_alternativo).slice(0, 500) : null,
    tipo: TIPOS_OK.has(o?.tipo) ? o.tipo : "manhwa",
    idioma_origem: String(o?.idioma_origem || "auto").slice(0, 40),
    descricao: o?.descricao ? String(o.descricao).slice(0, 4000) : null,
    capa_url: o?.capa_url ? String(o.capa_url).slice(0, 1000) : null,
    fonte_url: String(o?.fonte_url || "").slice(0, 1000),
    generos: Array.isArray(o?.generos) ? o.generos.slice(0, 20).map((g: unknown) => String(g).slice(0, 60)) : null,
  };
  for (const k of Object.keys(d)) if (d[k] === null || d[k] === "") delete d[k];
  return d;
}
async function obraDaFonte(userId: string, o: any, atualizar: boolean) {
  const d = limparObra(o);
  if (!d.fonte_url || !d.titulo) throw new Error("Dados da obra incompletos.");
  const { data: existe } = await admin.from("obras").select("id, titulo").eq("user_id", userId).eq("fonte_url", d.fonte_url).maybeSingle();
  if (existe) {
    if (atualizar) await admin.from("obras").update(d).eq("id", existe.id);
    return { obra_id: existe.id, criada: false };
  }
  const { data: cfg } = await admin.from("configuracoes").select("idioma_destino").eq("user_id", userId).maybeSingle();
  const { data: nova, error } = await admin.from("obras")
    .insert({ ...d, user_id: userId, idioma_destino: cfg?.idioma_destino || "Português (Brasil)" }).select("id").single();
  if (error) throw error;
  return { obra_id: nova.id, criada: true };
}
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

async function receberPagina(req: Request) {
  const userId = await usuarioDoToken(req.headers.get("x-token"));
  if (!userId) return json({ erro: "Botão de importação inválido. Gere um novo no site." }, 401);
  const tipo = (req.headers.get("content-type") || "").split(";")[0].trim();
  if (!EXT[tipo]) return json({ erro: `Formato de imagem não aceito: ${tipo}` }, 400);
  const capId = req.headers.get("x-capitulo") || "";
  const ordem = Number(req.headers.get("x-ordem"));
  if (!Number.isInteger(ordem) || ordem < 1) return json({ erro: "Ordem inválida." }, 400);
  const { data: cap } = await admin.from("capitulos").select("id, obra_id, user_id").eq("id", capId).maybeSingle();
  if (!cap || cap.user_id !== userId) return json({ erro: "Capítulo não encontrado." }, 404);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length < 100 || bytes.length > 20 * 1024 * 1024) return json({ erro: "Imagem vazia ou grande demais." }, 400);
  const path = `${userId}/${cap.obra_id}/${cap.id}/${String(ordem).padStart(3, "0")}-${crypto.randomUUID().slice(0, 8)}.${EXT[tipo]}`;
  const { error: e1 } = await admin.storage.from("obras").upload(path, bytes, { contentType: tipo, upsert: true });
  if (e1) throw e1;
  const { data: antiga } = await admin.from("paginas").select("original_path, traduzida_path").eq("capitulo_id", cap.id).eq("ordem", ordem).maybeSingle();
  const { error: e2 } = await admin.from("paginas").upsert({
    capitulo_id: cap.id, user_id: userId, ordem, original_path: path, traduzida_path: null,
    status: "pendente", baloes: [], erro: null, updated_at: new Date().toISOString(),
  }, { onConflict: "capitulo_id,ordem" });
  if (e2) throw e2;
  const velhos = [antiga?.original_path, antiga?.traduzida_path].filter(Boolean) as string[];
  if (velhos.length) await admin.storage.from("obras").remove(velhos);
  return json({ ok: true });
}

// ---------- servidor ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.headers.get("x-token") && (req.headers.get("content-type") || "").startsWith("image/")) return await receberPagina(req);
    const corpo = await req.json().catch(() => ({}));
    const acao = corpo.acao as string;

    // ações do botão de importação (autenticadas pelo token do botão)
    if (acao === "importar_obra" || acao === "importar_capitulo" || acao === "importar_verificar") {
      const userId = await usuarioDoToken(corpo.token);
      if (!userId) return json({ erro: "Botão de importação inválido. Gere um novo no site (Obras → Importar do comix.to)." }, 401);
      if (acao === "importar_verificar") return json({ ok: true });
      if (acao === "importar_obra") return json(await obraDaFonte(userId, corpo.obra, true));
      // importar_capitulo: cria (ou reaproveita) o capítulo e diz quais páginas já existem
      const { obra_id } = await obraDaFonte(userId, corpo.obra, false);
      const numero = Number(corpo.numero);
      if (!Number.isFinite(numero)) return json({ erro: "Número do capítulo inválido." }, 400);
      const { data: existe } = await admin.from("capitulos").select("id, paginas(ordem)").eq("obra_id", obra_id).eq("numero", numero).maybeSingle();
      if (existe) {
        const ja = (existe as any).paginas.map((p: any) => p.ordem);
        if (ja.length >= Number(corpo.total || 0) && !corpo.substituir) return json({ obra_id, capitulo_id: existe.id, pular: true, existentes: ja });
        return json({ obra_id, capitulo_id: existe.id, existentes: corpo.substituir ? [] : ja });
      }
      const { data: cap, error } = await admin.from("capitulos")
        .insert({ obra_id, user_id: userId, numero, titulo: corpo.titulo ? String(corpo.titulo).slice(0, 200) : null, fonte_url: corpo.fonte_url ? String(corpo.fonte_url).slice(0, 1000) : null })
        .select("id").single();
      if (error) throw error;
      return json({ obra_id, capitulo_id: cap.id, existentes: [] });
    }

    if (acao === "cadastrar") {
      const email = String(corpo.email || "").trim();
      const senha = String(corpo.senha || "");
      if (!email || senha.length < 6) return json({ erro: "Informe e-mail e senha (mínimo 6 caracteres)." }, 400);
      const { error } = await admin.auth.admin.createUser({ email, password: senha, email_confirm: true });
      if (error) return json({ erro: error.message }, 400);
      return json({ ok: true });
    }

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(token);
    const user = u?.user;
    if (!user) return json({ erro: "Faça login novamente." }, 401);

    if (acao === "status") {
      const chave = await chaveDo(user.id);
      const c = await credDo(user.id);
      const provedor = await provedorDo(user.id);
      return json({
        conectado: !!provedor,
        provedor,
        final: chave ? chave.slice(-4) : null,
        chave: chave ? { final: chave.slice(-4) } : null,
        chatgpt: c?.refresh_token ? { email: c.email } : null,
      });
    }

    if (acao === "salvar_chave") {
      const chave = String(corpo.chave || "").trim();
      if (!chave.startsWith("sk-")) return json({ erro: "A chave da OpenAI começa com sk-" }, 400);
      await openaiJson(chave, "/models");
      const { error } = await admin.from("chaves_api").upsert({ user_id: user.id, openai_key: chave, updated_at: new Date().toISOString() });
      if (error) throw error;
      return json({ ok: true, final: chave.slice(-4) });
    }

    if (acao === "remover_chave") {
      await admin.from("chaves_api").delete().eq("user_id", user.id);
      return json({ ok: true });
    }

    if (acao === "gerar_token_importacao") {
      const tk = "tdo_" + aleatorio(32);
      await admin.from("tokens_importacao").delete().eq("user_id", user.id);
      await admin.from("tokens_importacao").insert({ token_hash: await sha256(tk), user_id: user.id });
      return json({ token: tk });
    }

    if (acao === "usar_provedor") {
      const provedor = corpo.provedor === "chatgpt" ? "chatgpt" : "api";
      await admin.from("configuracoes").upsert({ user_id: user.id, provedor, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      return json({ ok: true, provedor });
    }

    // ----- login com a conta do ChatGPT -----
    if (acao === "chatgpt_iniciar") {
      const host = await hostIdDo(user.id);
      const c = await credDo(user.id);
      const reautorizar = !!c?.client_id;
      const state = aleatorio(), nonce = aleatorio(), verifier = aleatorio(48);
      const clientId = reautorizar ? c.client_id : "dynamic_agent_client";
      await admin.from("oauth_pendentes").delete().eq("user_id", user.id);
      await admin.from("oauth_pendentes").insert({ state, user_id: user.id, verifier, nonce, client_id: clientId, redirect_uri: REDIRECT });
      const p = new URLSearchParams({
        client_id: clientId,
        ext_agent_host_id: host,
        response_type: "code",
        redirect_uri: REDIRECT,
        scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        resource: OPENAI,
        state, nonce,
        code_challenge_method: "S256",
        code_challenge: await desafioPKCE(verifier),
      });
      if (reautorizar) {
        if (c.id_token) p.set("id_token_hint", c.id_token);
        else if (c.email) p.set("login_hint", c.email);
      } else {
        p.set("agent_name_hint", NOME_APP);
      }
      return json({ url: `${AUTH}/api/accounts/authorize?${p.toString()}` });
    }

    if (acao === "chatgpt_concluir") {
      const bruto = String(corpo.retorno || "").trim();
      let q: URLSearchParams;
      try {
        const u2 = new URL(bruto.startsWith("http") ? bruto : `http://x/?${bruto.replace(/^.*\?/, "")}`);
        q = u2.searchParams;
      } catch { return json({ erro: "Cole o endereço completo que apareceu depois de entrar (começa com http://127.0.0.1)." }, 400); }
      if (q.get("error")) {
        const e = q.get("error");
        return json({ erro: e === "access_denied" ? "Você não autorizou o uso do plano do ChatGPT. Tente de novo e toque em permitir." : `O ChatGPT recusou: ${e} ${q.get("error_description") || ""}` }, 400);
      }
      const code = q.get("code"), state = q.get("state");
      if (!code || !state) return json({ erro: "O endereço colado não tem o código de login. Copie o endereço inteiro da barra do navegador." }, 400);
      const { data: pend } = await admin.from("oauth_pendentes").select("*").eq("state", state).maybeSingle();
      if (!pend || pend.user_id !== user.id) return json({ erro: "Esse login é antigo ou de outra tentativa. Toque em “Continuar com o ChatGPT” de novo." }, 400);
      if (Date.now() - new Date(pend.created_at).getTime() > 15 * 60 * 1000) return json({ erro: "O login demorou demais. Comece de novo." }, 400);

      let clientId = pend.client_id;
      const emitido = q.get("client_id");
      if (clientId === "dynamic_agent_client") {
        if (!emitido || emitido === "dynamic_agent_client") return json({ erro: "O registro não terminou (faltou o client_id). Tente de novo." }, 400);
        clientId = emitido;
      } else if (emitido && emitido !== clientId) {
        return json({ erro: "O login voltou com um aplicativo diferente. Tente de novo." }, 400);
      }

      const r = await postForm(`${AUTH}/api/accounts/oauth/token`, {
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: pend.verifier,
        redirect_uri: pend.redirect_uri,
        resource: OPENAI,
      });
      await admin.from("oauth_pendentes").delete().eq("state", state);
      if (!r.ok) {
        if (r.dados?.error === "invalid_grant") return json({ erro: "Esse código já foi usado ou expirou. Toque em “Continuar com o ChatGPT” de novo." }, 400);
        return json({ erro: `Falha ao concluir o login (${r.status}): ${r.dados?.error_description || r.dados?.error || ""}` }, 400);
      }
      const t = r.dados;
      const { payload } = await jwtVerify(t.id_token, JWKS, { issuer: AUTH, audience: clientId });
      if (payload.nonce !== pend.nonce) return json({ erro: "Falha de segurança no login (nonce). Tente de novo." }, 400);
      const escopos = String(t.scope || "").split(/\s+/);
      if (!escopos.includes("chatgpt.tokens.use.direct")) {
        return json({ erro: "Login feito, mas sem permissão para usar o plano do ChatGPT. Use uma conta Plus/Pro e permita o uso do plano." }, 400);
      }
      const anterior = await credDo(user.id);
      if (anterior?.subject && anterior.client_id === clientId && anterior.subject !== payload.sub) {
        return json({ erro: "Você entrou com outra conta do ChatGPT. Desconecte a atual antes de trocar." }, 400);
      }
      await salvarTokens(user.id, t, {
        client_id: clientId,
        email: (payload as any).email || anterior?.email || null,
        subject: payload.sub,
      });
      await admin.from("configuracoes").upsert({ user_id: user.id, provedor: "chatgpt", updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      return json({ ok: true, email: (payload as any).email || null });
    }

    if (acao === "chatgpt_desconectar") {
      const c = await credDo(user.id);
      let confirmado = true;
      if (c?.refresh_token && c?.client_id) {
        try {
          const conf = await (await fetch(`${AUTH}/.well-known/openid-configuration`)).json();
          if (conf.revocation_endpoint) {
            const r = await postForm(conf.revocation_endpoint, { token: c.refresh_token, token_type_hint: "refresh_token", client_id: c.client_id });
            confirmado = r.ok;
          } else confirmado = false;
        } catch { confirmado = false; }
      }
      // mantém client_id e host para um próximo login
      await admin.from("credenciais_chatgpt").update({ access_token: null, refresh_token: null, id_token: null, expires_at: null, scopes: null }).eq("user_id", user.id);
      await admin.from("configuracoes").upsert({ user_id: user.id, provedor: "api", updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      return json({ ok: true, revogado: confirmado });
    }

    if (acao === "listar_modelos") {
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API primeiro." }, 400);
      if (provedor === "chatgpt") {
        const tk = await tokenChatGPT(user.id);
        const dados = await openaiJson(tk, "/models");
        const lista = Array.isArray(dados.models)
          ? dados.models.filter((m: any) => !m.visibility || m.visibility === "list").map((m: any) => m.slug || m.id)
          : (dados.data || []).map((m: any) => m.id);
        const modelos = lista.filter(Boolean);
        return json({ modelos, recomendados: modelos.slice(0, 3), provedor });
      }
      const chave = (await chaveDo(user.id))!;
      const dados = await openaiJson(chave, "/models");
      const ids: string[] = (dados.data || [])
        .map((m: any) => m.id as string)
        .filter((id: string) => /^(gpt-|o\d|chatgpt-)/.test(id) && !EXCLUIR.test(id));
      ids.sort((a, b) => {
        const ra = RECOMENDADOS.indexOf(a), rb = RECOMENDADOS.indexOf(b);
        if (ra !== -1 || rb !== -1) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
        return b.localeCompare(a);
      });
      return json({ modelos: ids, recomendados: RECOMENDADOS.filter((r) => ids.includes(r)), provedor });
    }

    if (acao === "traduzir") {
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API na aba Conexão IA." }, 400);

      const { data: pagina, error: e1 } = await admin
        .from("paginas")
        .select("id, user_id, ordem, original_path, capitulo_id, capitulos(numero, obra_id, obras(titulo, tipo, idioma_origem, idioma_destino, glossario))")
        .eq("id", corpo.pagina_id)
        .maybeSingle();
      if (e1) throw e1;
      if (!pagina || pagina.user_id !== user.id) return json({ erro: "Página não encontrada." }, 404);

      const { data: cfg } = await admin.from("configuracoes").select("modelo, idioma_destino").eq("user_id", user.id).maybeSingle();
      const cap: any = pagina.capitulos;
      const obra: any = cap?.obras;
      const modelo = String(corpo.modelo || cfg?.modelo || "gpt-4o");
      const destino = String(corpo.idioma_destino || obra?.idioma_destino || cfg?.idioma_destino || "Português (Brasil)");

      const { data: anteriores } = await admin
        .from("paginas").select("ordem, baloes")
        .eq("capitulo_id", pagina.capitulo_id).lt("ordem", pagina.ordem)
        .order("ordem", { ascending: false }).limit(2);
      const contexto = (anteriores || []).reverse()
        .map((p: any) => (p.baloes || []).map((b: any) => `- ${b.original} => ${b.traducao}`).join("\n"))
        .filter(Boolean).join("\n");

      await admin.from("paginas").update({ status: "traduzindo", erro: null, updated_at: new Date().toISOString() }).eq("id", pagina.id);

      try {
        const { data: url, error: e2 } = await admin.storage.from("obras").createSignedUrl(pagina.original_path, 900);
        if (e2 || !url) throw new Error("Não consegui abrir a imagem original.");
        const sistema = promptSistema({
          tipo: obra?.tipo || "manhwa", origem: obra?.idioma_origem || "auto", destino,
          titulo: obra?.titulo || "", glossario: obra?.glossario || "", contexto,
        });

        const conteudo = await perguntarModelo(user.id, provedor, modelo, sistema, "Traduza todos os textos desta página e devolva só o JSON.", [url.signedUrl]);
        const baloes = lerBaloes(conteudo);
        await admin.from("paginas").update({
          baloes, modelo, status: "traduzida", erro: null, updated_at: new Date().toISOString(),
        }).eq("id", pagina.id);
        return json({ baloes, modelo, provedor });
      } catch (err) {
        const msg = (err as Error).message || String(err);
        await admin.from("paginas").update({ status: "erro", erro: msg, updated_at: new Date().toISOString() }).eq("id", pagina.id);
        return json({ erro: msg }, 502);
      }
    }

    if (acao === "revisar") {
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API na aba Conexão IA." }, 400);
      const { data: pagina } = await admin
        .from("paginas")
        .select("id, user_id, original_path, traduzida_path, baloes, capitulos(obras(idioma_destino, glossario))")
        .eq("id", corpo.pagina_id).maybeSingle();
      if (!pagina || pagina.user_id !== user.id) return json({ erro: "Página não encontrada." }, 404);
      if (!pagina.traduzida_path) return json({ erro: "Salve a página traduzida antes de revisar." }, 400);
      const { data: cfg } = await admin.from("configuracoes").select("modelo, idioma_destino").eq("user_id", user.id).maybeSingle();
      const obra: any = (pagina.capitulos as any)?.obras;
      const modelo = String(corpo.modelo || cfg?.modelo || "gpt-4o");
      const { data: u1 } = await admin.storage.from("obras").createSignedUrl(pagina.original_path, 900);
      const { data: u2 } = await admin.storage.from("obras").createSignedUrl(pagina.traduzida_path, 900);
      if (!u1 || !u2) throw new Error("Não consegui abrir as imagens da página.");
      const sistema = promptRevisao({ destino: obra?.idioma_destino || cfg?.idioma_destino || "Português (Brasil)", glossario: obra?.glossario || "", baloes: (pagina.baloes as any[]) || [] });
      const conteudo = await perguntarModelo(user.id, provedor, modelo, sistema, "Revise a página traduzida e devolva só o JSON.", [u1.signedUrl, u2.signedUrl]);
      const r = lerJson(conteudo);
      const problemas = (Array.isArray(r.problemas) ? r.problemas : []).map((p: any) => ({
        balao: Number.isInteger(Number(p.balao)) ? Number(p.balao) : null,
        tipo: String(p.tipo || "outro"),
        descricao: String(p.descricao || "").slice(0, 300),
        correcao: p.correcao ? String(p.correcao).slice(0, 1000) : null,
      }));
      const faltando = (Array.isArray(r.faltando) ? r.faltando : []).map(normalizarBalao).filter((b: any) => b.traducao.trim());
      return json({ ok: !!r.ok && !problemas.length && !faltando.length, nota: Number(r.nota) || null, problemas, faltando, modelo });
    }

    return json({ erro: "Ação desconhecida." }, 400);
  } catch (err) {
    return json({ erro: (err as Error).message || String(err) }, 500);
  }
});
