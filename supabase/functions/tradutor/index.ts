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
//   traduzir         { pagina_id, modelo?, idioma_destino?, so_ler? }
//   traduzir_balao   { pagina_id, imagem, modelo?, contexto?, manual?, dica? } -> { ignorar, motivo, original, traducao, tipo, texto, rotacao }
//   encurtar         { pagina_id, textos:[{original, traducao, max}] } -> { textos }  (tradução que não coube, mais curta)
//   repintar         { imagem, mascara, modelo? } -> { imagem }  (IA de imagem redesenha a arte na área da máscara;
//                                               só com chave de API — o plano do ChatGPT não libera a ferramenta de imagem)
//   capacidade_imagem                        -> { ok, via, detalhe }  (a conta consegue usar a IA de imagem?)
//   testar_conexao   { modelo? }             -> { passos:[{id, ok, texto}] }  (conta, modelo, leitura de imagem, IA de imagem)
// Erros voltam como { erro, tipo, codigo }: tipo = temporario | limite | fatal | indisponivel | pedido.
//   publicar_capitulo { capitulo_id, usar_original? } -> { paginas:[links], json:{im1,im2,…} } (links públicos fixos)
//   bettermanga_ligar { codigo } / bettermanga_status / bettermanga_desligar
//   bettermanga_obra { obra_id } / bettermanga_buscar { busca }
//   bettermanga_enviar_obra { obra_id, dados, serie_id?, atualizar? } / bettermanga_enviar_capitulo { capitulo_id, publicar, substituir, usar_original }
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
  try { return JSON.parse(texto); } catch { return { raw: texto.slice(0, 2000) }; }
}

// ---------- erros da IA: dizem ao site se deve repetir, esperar ou parar ----------
//   temporario   -> falha passageira (rede, servidor da OpenAI, resposta cortada, demora): repetir
//   limite       -> muitos pedidos seguidos: esperar um pouco e repetir
//   fatal        -> sem conexão, limite do plano, modelo inexistente: parar e avisar
//   indisponivel -> a conta não tem esse recurso (ex.: IA de imagem no plano do ChatGPT): não tentar de novo
//   pedido       -> o pedido em si tem problema (imagem ruim etc.)
type TipoErro = "temporario" | "limite" | "fatal" | "indisponivel" | "pedido";
class ErroIA extends Error {
  tipo: TipoErro;
  status: number;
  codigo: string;
  constructor(mensagem: string, tipo: TipoErro = "temporario", status = 502, codigo = "") {
    super(mensagem);
    this.tipo = tipo;
    this.status = status;
    this.codigo = codigo;
  }
}
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const codigoDe = (d: any) => String((typeof d?.error === "string" ? d.error : d?.error?.code || d?.error?.type) || d?.code || "");
const mensagemDe = (d: any) =>
  String(d?.error?.message || d?.error_description || d?.message || (typeof d?.raw === "string" ? d.raw : "") || "").replace(/\s+/g, " ").trim().slice(0, 300);
const SEM_IMAGEM = "A conta do ChatGPT não permite a IA de imagem (redesenhar a arte embaixo do texto): a OpenAI só libera isso com chave de API. O texto sobre o desenho é apagado pela limpeza automática do site.";
const demorou = (ms: number) =>
  new ErroIA(`A IA demorou demais para responder (mais de ${Math.round(ms / 1000)} s). O site tenta de novo com menos raciocínio.`, "temporario", 504, "tempo");

// Erro da OpenAI (resposta HTTP ou evento do streaming) -> mensagem em português + o que o site deve fazer.
function erroOpenAI(status: number, d: any, provedor = "chatgpt"): ErroIA {
  const cod = codigoDe(d), msg = mensagemDe(d), tudo = `${cod} ${msg}`;
  const param = String(d?.error?.param || "");
  const original = `OpenAI (${status || cod || "erro"}): ${msg || cod || "sem detalhes"}`;
  // estes dois o próprio servidor resolve (tenta sem raciocínio / com detalhe "high")
  if (/reasoning|effort/i.test(`${param} ${msg}`)) return new ErroIA(original, "pedido", 400, cod || "effort");
  if (/(^|\.)detail$/.test(param) || /'detail'|\.detail\b/.test(msg)) return new ErroIA(original, "pedido", 400, "detail");
  if (cod === "subscription_sharing_unsupported_capability" || /subscription sharing/i.test(msg)) return new ErroIA(SEM_IMAGEM, "indisponivel", 409, cod || "sem_imagem");
  if (/usage_limit|usage_not_included|plan_limit|limit_reached/i.test(tudo))
    return new ErroIA("ChatGPT: o limite de uso do seu plano acabou por agora. Tente mais tarde ou use a chave de API.", "fatal", 429, cod);
  if (/insufficient_quota|billing/i.test(tudo)) return new ErroIA("A chave de API está sem crédito (quota/billing). Confira em platform.openai.com.", "fatal", 402, cod);
  if (status === 429 || /rate_limit|too many requests/i.test(tudo))
    return new ErroIA("OpenAI (429): muitos pedidos seguidos (rate limit). O site espera um pouco e tenta de novo.", "limite", 429, cod || "rate_limit");
  if (status === 401) {
    return provedor === "api"
      ? new ErroIA("A OpenAI recusou a chave de API (401). Confira a chave na aba Conexão IA.", "fatal", 401, cod)
      : new ErroIA("A conexão com o ChatGPT expirou. Entre de novo na aba Conexão IA.", "fatal", 401, cod);
  }
  if (cod === "model_not_found" || /model.{0,60}(does not exist|not found|not available|is not supported|isn't supported)/i.test(msg))
    return new ErroIA(`O modelo escolhido não existe ou não está liberado na sua conta. Escolha outro na aba Conexão IA. (${msg.slice(0, 140)})`, "fatal", 400, cod || "model_not_found");
  if (status === 403) return new ErroIA(`A OpenAI recusou o pedido (403): ${msg || cod}`, "fatal", 403, cod);
  if (/context_length|context window|maximum context|too many tokens|string_above_max_length/i.test(tudo))
    return new ErroIA("A imagem ou o texto é grande demais para o modelo de uma vez.", "pedido", 413, cod || "context_length");
  if (/failed to (download|fetch)|timeout while downloading|downloading image/i.test(tudo))
    return new ErroIA("A OpenAI não conseguiu baixar a imagem da página agora. O site tenta de novo.", "temporario", 503, cod || "download");
  if (/invalid_image|image_parse|unsupported image|image.{0,30}(too large|invalid|could not|unable)/i.test(tudo))
    return new ErroIA(`A IA não conseguiu abrir a imagem (${msg.slice(0, 120) || cod}).`, "pedido", 400, cod || "imagem");
  if (status >= 500 || /server_error|overloaded|temporarily|timed? ?out|try again/i.test(tudo))
    return new ErroIA(`A OpenAI falhou por um instante (${status || cod || "erro do servidor"}). O site tenta de novo.`, "temporario", 503, cod || "servidor");
  return new ErroIA(original, "pedido", status >= 400 && status < 500 ? status : 400, cod);
}

// Requisição com tempo limite (a função do servidor é encerrada em 150 s).
async function buscar(url: string, init: RequestInit, limiteMs: number) {
  const ctl = new AbortController();
  const relogio = setTimeout(() => ctl.abort(), limiteMs);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch (e) {
    if (ctl.signal.aborted) throw demorou(limiteMs);
    throw new ErroIA(`Não consegui falar com a OpenAI agora (rede: ${(e as Error).message?.slice(0, 80) || "falha"}). O site tenta de novo.`, "temporario", 503, "rede");
  } finally {
    clearTimeout(relogio);
  }
}

async function openaiJson(token: string, caminho: string, init: RequestInit = {}, provedor = "api", limiteMs = 130_000) {
  const r = await buscar(OPENAI + caminho, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) },
  }, limiteMs);
  const dados = await lerResposta(r);
  if (!r.ok) throw erroOpenAI(r.status, dados, provedor);
  return dados;
}

async function postForm(url: string, campos: Record<string, string>, limiteMs = 15_000) {
  const r = await buscar(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(campos),
  }, limiteMs);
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

// "earliest_refresh_at" da OpenAI (segundos, milissegundos ou data) -> ISO, ou null.
function quandoPodeRenovar(t: any): string | null {
  const v = t?.earliest_refresh_at;
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

async function salvarTokens(userId: string, t: any, extra: Record<string, unknown> = {}) {
  const agora = new Date();
  const dados: Record<string, unknown> = {
    access_token: t.access_token,
    expires_at: new Date(agora.getTime() + (Number(t.expires_in) || 3600) * 1000).toISOString(),
    scopes: t.scope ?? undefined,
    renovar_apos: quandoPodeRenovar(t),
    renovando_ate: null,
    desconectado_em: null,
    desconectado_motivo: null,
    saved_at: agora.toISOString(),
    updated_at: agora.toISOString(),
    ...extra,
  };
  if (t.refresh_token) dados.refresh_token = t.refresh_token;
  if (t.id_token) dados.id_token = t.id_token;
  for (const k of Object.keys(dados)) if (dados[k] === undefined) delete dados[k];
  await admin.from("credenciais_chatgpt").update(dados).eq("user_id", userId);
}

// Renova 5 min antes de vencer, mas não antes do "earliest_refresh_at" que a OpenAI mandou
// (a não ser que o token já esteja vencendo).
const MARGEM_RENOVAR = 5 * 60 * 1000;
const restaDo = (c: any) => (c?.expires_at ? new Date(c.expires_at).getTime() : 0) - Date.now();
function precisaRenovar(c: any) {
  const resta = restaDo(c);
  if (resta > MARGEM_RENOVAR) return false;
  const apos = c.renovar_apos ? new Date(c.renovar_apos).getTime() : 0;
  return !(apos && Date.now() < apos && resta > 30_000);
}

// Devolve um access token válido. A renovação é feita por UMA chamada de cada vez (trava no banco):
// o refresh token muda a cada renovação, e duas renovações ao mesmo tempo usariam o mesmo token
// velho — a OpenAI trata isso como reuso e derruba a conexão (era o que desconectava no meio do lote).
async function tokenChatGPT(userId: string, forcar = false): Promise<string> {
  let visto: string | null = null;
  for (let volta = 0; volta < 50; volta++) {
    const c = await credDo(userId);
    if (!c?.access_token || !c?.refresh_token || !c?.client_id) {
      throw new ErroIA(
        c?.desconectado_motivo ? `A conexão com o ChatGPT caiu: ${c.desconectado_motivo} Entre de novo na aba Conexão IA.` : "Conecte sua conta do ChatGPT na aba Conexão IA.",
        "fatal", 401, "sem_conexao",
      );
    }
    if (visto === null) visto = c.refresh_token;
    if (c.refresh_token !== visto) return c.access_token; // outra chamada renovou enquanto esta esperava
    if (!forcar && !precisaRenovar(c)) return c.access_token;
    const { data: pegou, error } = await admin.rpc("tdo_travar_renovacao", { p_user: userId, p_refresh: c.refresh_token, p_segundos: 25 });
    if (error) {
      console.error(JSON.stringify({ evento: "trava_renovacao", erro: error.message }));
      return await renovarToken(userId, c);
    }
    if (pegou === true) return await renovarToken(userId, c);
    // outra chamada está renovando agora: enquanto o token atual valer, usa ele; senão espera a renovação
    if (!forcar && restaDo(c) > 20_000) return c.access_token;
    await espera(450 + Math.random() * 300);
  }
  throw new ErroIA("A renovação do acesso ao ChatGPT está demorando. O site tenta de novo.", "temporario", 503, "renovando");
}

async function renovarToken(userId: string, c: any): Promise<string> {
  const soltar = () => admin.from("credenciais_chatgpt").update({ renovando_ate: null }).eq("user_id", userId).eq("refresh_token", c.refresh_token);
  let r;
  try {
    r = await postForm(`${AUTH}/api/accounts/oauth/token`, {
      grant_type: "refresh_token",
      client_id: c.client_id,
      refresh_token: c.refresh_token,
      resource: OPENAI,
    });
  } catch {
    await soltar();
    throw new ErroIA("Não consegui falar com o login do ChatGPT agora (rede). O site tenta de novo.", "temporario", 503, "rede");
  }
  if (!r.ok) {
    await soltar();
    const cod = codigoDe(r.dados), desc = mensagemDe(r.dados), tudo = `${cod} ${desc}`;
    console.error(JSON.stringify({ evento: "renovar_token", status: r.status, codigo: cod, mensagem: desc.slice(0, 200) }));
    const cedo = /too.?early|earliest/i.test(tudo) || (!!c.renovar_apos && Date.now() < new Date(c.renovar_apos).getTime());
    const morto = /invalid_grant|refresh_token_(reused|expired|invalidated|revoked)|token_revoked|invalid_token/i.test(tudo);
    if (morto && !cedo) {
      const atual = await credDo(userId);
      if (atual?.refresh_token && atual.refresh_token !== c.refresh_token && atual.access_token) return atual.access_token;
      const motivo = /reused/i.test(tudo) ? "o acesso foi renovado duas vezes ao mesmo tempo e a OpenAI cancelou a sessão."
        : /expired/i.test(tudo) ? "a sessão salva venceu."
        : /revoked|invalidated/i.test(tudo) ? "o acesso foi cancelado no ChatGPT (Configurações → Conexões de login)."
        : "o ChatGPT não aceitou mais a sessão salva.";
      await admin.from("credenciais_chatgpt").update({
        access_token: null, refresh_token: null, expires_at: null, renovando_ate: null, renovar_apos: null,
        desconectado_em: new Date().toISOString(), desconectado_motivo: `${motivo} (${cod || r.status})`,
      }).eq("user_id", userId).eq("refresh_token", c.refresh_token);
      throw new ErroIA(`A conexão com o ChatGPT expirou: ${motivo} Entre de novo na aba Conexão IA.`, "fatal", 401, cod || "invalid_grant");
    }
    if (r.status === 429 || cedo) {
      if (restaDo(c) > 15_000) return c.access_token; // ainda vale: usa e renova depois
      throw new ErroIA("O login do ChatGPT pediu para esperar um pouco antes de renovar o acesso. O site tenta de novo.", "limite", 429, cod || "renovar_cedo");
    }
    throw new ErroIA(`Não consegui renovar o acesso ao ChatGPT (${r.status}${cod ? `: ${cod}` : ""}). O site tenta de novo.`, "temporario", 503, cod || "renovar");
  }
  const d = r.dados;
  const agora = Date.now();
  const novo: Record<string, unknown> = {
    access_token: d.access_token,
    refresh_token: d.refresh_token || c.refresh_token,
    expires_at: new Date(agora + (Number(d.expires_in) || 3600) * 1000).toISOString(),
    renovar_apos: quandoPodeRenovar(d),
    scopes: d.scope || c.scopes,
    renovando_ate: null,
    desconectado_em: null,
    desconectado_motivo: null,
    saved_at: new Date(agora).toISOString(),
    updated_at: new Date(agora).toISOString(),
  };
  if (d.id_token) novo.id_token = d.id_token;
  // só grava se a linha ainda for a mesma (um login novo no meio do caminho vale mais)
  const { data: gravado, error } = await admin.from("credenciais_chatgpt").update(novo)
    .eq("user_id", userId).eq("refresh_token", c.refresh_token).select("user_id");
  console.log(JSON.stringify({ evento: "renovar_token", ok: true, gravou: !!gravado?.length, erro: error?.message, expira_em_s: d.expires_in, renovar_apos: novo.renovar_apos }));
  return d.access_token;
}

// Chamada à Responses API com streaming (obrigatório para o plano do ChatGPT), com tempo limite.
const LIMITE_IA_MS = 130_000;
async function responsesStream(token: string, corpo: Record<string, unknown>, limiteMs = LIMITE_IA_MS) {
  const ctl = new AbortController();
  const relogio = setTimeout(() => ctl.abort(), limiteMs);
  try {
    let r: Response;
    try {
      r = await fetch(`${OPENAI}/responses`, {
        method: "POST",
        signal: ctl.signal,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ ...corpo, store: false, stream: true }),
      });
    } catch (e) {
      if (ctl.signal.aborted) throw demorou(limiteMs);
      throw new ErroIA(`Não consegui falar com a OpenAI agora (rede: ${(e as Error).message?.slice(0, 80) || "falha"}). O site tenta de novo.`, "temporario", 503, "rede");
    }
    if (!r.ok || !r.body) throw erroOpenAI(r.status, await lerResposta(r), "chatgpt");
    const leitor = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", texto = "", concluido = false, uso = null, imagem: string | null = null;
    while (true) {
      let pedaco;
      try { pedaco = await leitor.read(); }
      catch {
        if (ctl.signal.aborted) throw demorou(limiteMs);
        throw new ErroIA("A conexão com a OpenAI caiu no meio da resposta. O site tenta de novo.", "temporario", 503, "stream");
      }
      if (pedaco.done) break;
      buffer += pedaco.value;
      let i;
      while ((i = buffer.indexOf("\n\n")) >= 0) {
        const bloco = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const dados = bloco.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
        if (!dados || dados === "[DONE]") continue;
        let ev: any;
        try { ev = JSON.parse(dados); } catch { continue; }
        if (ev.type === "response.output_text.delta") texto += ev.delta || "";
        else if (ev.type === "response.output_item.done" && ev.item?.type === "image_generation_call" && ev.item.result) imagem = ev.item.result;
        else if (ev.type === "response.completed") { concluido = true; uso = ev.response?.usage || null; }
        else if (ev.type === "response.failed" || ev.type === "error") {
          throw erroOpenAI(0, { error: ev.response?.error || ev.error || { code: ev.code, message: ev.message } }, "chatgpt");
        } else if (ev.type === "response.incomplete") {
          const motivo = String(ev.response?.incomplete_details?.reason || "");
          if (/content/i.test(motivo)) throw new ErroIA("A OpenAI recusou esta imagem pelo filtro de conteúdo.", "pedido", 422, "content_filter");
          throw new ErroIA(`A resposta da IA ficou incompleta (${motivo || "motivo desconhecido"}). O site tenta de novo com menos raciocínio.`, "temporario", 503, motivo || "incompleta");
        }
      }
    }
    if (!concluido) throw new ErroIA("A resposta da OpenAI terminou antes de concluir. O site tenta de novo.", "temporario", 503, "incompleta");
    return { texto, uso, imagem };
  } finally {
    clearTimeout(relogio);
  }
}

// ---------- tradução ----------
const EXCLUIR = /(audio|realtime|tts|transcribe|whisper|dall-e|image|embedding|moderation|search|instruct|babbage|davinci|computer-use|codex)/i;
const RECOMENDADOS = ["gpt-5.1", "gpt-5", "gpt-4.1", "gpt-4o", "o3", "gpt-5-mini", "gpt-4.1-mini", "gpt-4o-mini", "o4-mini"];

function limitar(n: unknown, min = 0, max = 100) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

// O que entra na tradução (vale para traduzir e para revisar).
type Escopo = { placas: boolean; sfx: boolean };
function escopoDa(obra: any): Escopo {
  return { placas: obra?.traduzir_placas !== false, sfx: obra?.traduzir_sfx === true };
}
function regrasEscopo(e: Escopo, destino: string, paginaInteira = true) {
  return `O QUE TRADUZIR (analise cada texto antes de decidir; na dúvida sobre algo irrelevante, NÃO inclua):
- SEMPRE: falas, gritos, pensamentos, caixas de narração e mensagens que os personagens leem ou escrevem (celular, carta, bilhete).
- ${e.placas ? "SÓ SE IMPORTAR PARA A HISTÓRIA" : "NÃO"}: placas, letreiros, telas, avisos, títulos e outros textos escritos na cena${e.placas ? " (ignore os que são só enfeite do cenário ou não mudam nada para o leitor)" : ""}.
- ${e.sfx ? "SIM, mas só os legíveis e com sentido" : "NÃO"}: efeitos sonoros / onomatopeias desenhados na arte (BAM, DOH, ARGH, 쾅, ドン…).
- NUNCA: marca d'água, créditos da scan, nome/logo de site, número de página, assinatura do autor, texto ilegível, letras soltas sem sentido, texto que já está em ${destino}, texto que ficaria igual traduzido (só um nome, só "...", "?!", só números).${paginaInteira ? `
- Balão CORTADO pela borda de cima ou de baixo da imagem (continua na página vizinha): traduza mesmo assim, com o texto que dá para ler, e marque a caixa até a borda — o site junta as páginas.
- Antes de responder, confira a imagem de novo de cima a baixo: TODO balão de fala/pensamento/narração tem que estar na lista (balão esquecido fica em inglês na página final). Dois balões grudados = duas entradas, cada uma com a caixa do próprio texto.` : ""}`;
}

function promptSistema(o: { tipo: string; origem: string; destino: string; titulo: string; glossario?: string; contexto?: string; escopo: Escopo; parte?: { i: number; n: number } }) {
  const ordem = o.tipo === "manga"
    ? "Mangá japonês: a ordem de leitura é da direita para a esquerda, de cima para baixo."
    : "A ordem de leitura é de cima para baixo e da esquerda para a direita.";
  return `Você é um tradutor profissional de scanlation (mangá, manhwa, manhua, comics).
Obra: "${o.titulo}" (${o.tipo}). Idioma de origem: ${o.origem === "auto" ? "detecte automaticamente" : o.origem}. Traduza para: ${o.destino}.
${ordem}

Tarefa: leia a página inteira, entenda a cena e traduza os textos que o leitor PRECISA ler — não tudo o que tem letra.
${regrasEscopo(o.escopo, o.destino)}
${o.parte ? `\nATENÇÃO: esta imagem é o TRECHO ${o.parte.i} de ${o.parte.n} de uma página longa (webtoon). As posições são em porcentagem DESTE trecho. Os trechos se sobrepõem: texto cortado pela borda do trecho também aparece inteiro no trecho vizinho — traduza mesmo assim o que dá para ler; o site tira as repetições.\n` : ""}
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
- "rotacao": se o texto original estiver INCLINADO (efeito sonoro em diagonal, placa torta, texto acompanhando um objeto), o ângulo em graus, de -90 a 90, positivo = sentido horário (a linha desce para a direita). Texto reto = 0. As caixas continuam retas (sem girar) em volta do texto.

Glossário automático: em "termos", liste os NOMES PRÓPRIOS (personagens, lugares, grupos, técnicas, títulos) e termos especiais desta página que NÃO estão no glossário, com a forma que você usou na tradução — para manter igual nos próximos capítulos. Nada de palavras comuns. Se não houver, "termos": [].

Responda APENAS com JSON neste formato, sem nenhum texto antes ou depois:
{"baloes":[{"texto":[30.5,12.2,22,6],"area":[27,10,29,11],"rotacao":0,"tipo":"fala","original":"texto original","traducao":"texto traduzido"}],"termos":[{"original":"성진우","traducao":"Sung Jinwoo"}]}
tipo pode ser: fala, grito, pensamento, narracao, placa, sfx. Ordene na ordem de leitura. Se não houver texto, responda {"baloes":[],"termos":[]}.`;
}

// Um texto só (recorte em volta de um balão que o site achou sem tradução, ou que você marcou no editor).
function promptBalao(o: { tipo: string; origem: string; destino: string; titulo: string; glossario?: string; contexto?: string; escopo: Escopo; dica?: string }) {
  return `Você é um tradutor profissional de scanlation (mangá, manhwa, manhua, comics).
Obra: "${o.titulo}" (${o.tipo}). Idioma de origem: ${o.origem === "auto" ? "detecte automaticamente" : o.origem}. Traduza para: ${o.destino}.

Você recebe um RECORTE de uma página. No MEIO do recorte há um texto (balão de fala, pensamento, caixa de narração, placa ou efeito sonoro). O resto do recorte só dá contexto: textos cortados nas bordas do recorte NÃO fazem parte do pedido.
${regrasEscopo(o.escopo, o.destino, false)}
${o.dica ? `\nO usuário marcou este texto à mão${o.dica.trim() ? ` (observação dele: ${o.dica.trim()})` : ""}: traduza mesmo que pareça pouco importante, a não ser que seja marca d'água ou crédito.\n` : ""}
Tarefa:
1. Leia o texto do meio do recorte inteiro (todo o balão/caixa onde ele está, todas as linhas).
2. Se ele NÃO precisa de tradução pelas regras acima, responda {"ignorar":true,"motivo":"curto, em português"}.
3. Se precisa: tradução natural e fluida, como uma scan de qualidade; mantenha o tom e as gírias; nomes próprios como estão (ou como no glossário); tamanho parecido com o original para caber no balão.
${o.glossario ? `\nGlossário obrigatório (use exatamente estes termos):\n${o.glossario}\n` : ""}${o.contexto ? `\nOutros textos desta página (para manter coerência):\n${o.contexto}\n` : ""}
Responda APENAS com JSON, sem nada antes ou depois:
{"ignorar":false,"tipo":"fala","original":"texto original","traducao":"texto traduzido","texto":[x,y,largura,altura],"rotacao":0}
- "texto": a menor caixa que contém as letras originais DESSE texto, em porcentagem do RECORTE (0 a 100), com x,y no canto superior esquerdo.
- "rotacao": se o texto estiver inclinado, o ângulo em graus (-90 a 90, positivo = sentido horário); reto = 0.
- tipo pode ser: fala, grito, pensamento, narracao, placa, sfx.`;
}

function promptRevisao(o: { destino: string; glossario?: string; baloes: any[]; escopo: Escopo }) {
  return `Você é o revisor final de uma scanlation traduzida para ${o.destino}.
Você recebe DUAS imagens: a primeira é a página ORIGINAL, a segunda é a página TRADUZIDA (resultado final).
Lista numerada dos balões traduzidos (índice começa em 0):
${o.baloes.map((b, i) => `${i}. [${b.tipo || "fala"}] original: ${JSON.stringify(b.original || "")} | tradução: ${JSON.stringify(b.traducao || "")}`).join("\n")}
${o.glossario ? `\nGlossário obrigatório:\n${o.glossario}\n` : ""}
${regrasEscopo(o.escopo, o.destino)}

Verifique na imagem traduzida:
1. Texto ORIGINAL que ainda aparece (letras, pedaços de letras, pontuação) — tipo "sobrou_original".
2. Texto que DEVE ser traduzido (pelas regras acima) e não foi — vai em "faltando" (informe as caixas). Não ponha ali o que as regras mandam deixar sem traduzir.
3. Tradução cortada, saindo do balão, pequena demais ou ilegível — tipo "layout".
4. Tradução errada, sem sentido, literal demais ou com erro de português — tipo "traducao" (dê a correção).
5. Onde o texto original foi apagado: mancha, borrão, retângulo/caixa de cor diferente, degradê quebrado, traço do desenho cortado ou fundo que não combina com o resto — tipo "mancha".
6. Tradução com uma letra ou sílaba por linha, palavra cortada no meio, texto encostando/passando da borda ou dos espinhos do balão — tipo "layout" (em "correcao", se ajudar, uma versão mais curta do texto).
7. Balão da lista que NÃO deveria ter sido traduzido pelas regras acima (marca d'água, crédito, enfeite, texto igual ao original${o.escopo.sfx ? "" : ", efeito sonoro"}${o.escopo.placas ? "" : ", placa"}) — tipo "desnecessario" (o site volta a mostrar o original ali).
Olhe cada balão com atenção, detalhe por detalhe, comparando as duas imagens.

Responda APENAS com JSON:
{"ok":true|false,"nota":0-10,"problemas":[{"balao":0,"tipo":"traducao","descricao":"curta, em português","correcao":"novo texto (só para tipo traducao)"}],
 "faltando":[{"texto":[x,y,w,h],"area":[x,y,w,h],"tipo":"fala","original":"...","traducao":"..."}]}
Coordenadas em porcentagem da imagem (0-100). Se estiver tudo certo: {"ok":true,"nota":10,"problemas":[],"faltando":[]}.`;
}

function lerJson(conteudo: string) {
  try { return JSON.parse(conteudo); } catch {
    const m = conteudo.match(/\{[\s\S]*\}/);
    try { if (m) return JSON.parse(m[0]); } catch { /* abaixo */ }
    // resposta cortada ou fora do formato: costuma dar certo na segunda vez
    throw new ErroIA("A IA não devolveu a resposta no formato esperado. O site tenta de novo.", "temporario", 502, "formato");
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
  const giro = Number.isFinite(Number(b.rotacao)) ? Math.round(limitar(b.rotacao, -90, 90) * 2) / 2 : 0;
  return {
    x, y, w, h, tx, ty, tw, th,
    ...(Math.abs(giro) >= 3 ? { rotacao: giro } : {}),
    tipo: tipos.includes(String(b.tipo)) ? String(b.tipo) : "fala",
    original: String(b.original || ""),
    traducao: String(b.traducao || ""),
  };
}

// Tira o que não precisa de tradução: vazio, igual ao original e (se a obra não quer) efeitos sonoros.
const semSinais = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, "");
function precisaTraduzir(b: any, e: Escopo) {
  if (!b.traducao.trim()) return false;
  if (!e.sfx && b.tipo === "sfx") return false;
  if (!e.placas && b.tipo === "placa") return false;
  const o = semSinais(b.original), t = semSinais(b.traducao);
  return !(o === t || (!t && !o));
}
function lerBaloes(conteudo: string, e: Escopo) {
  const parsed = lerJson(conteudo);
  const baloes = (Array.isArray(parsed.baloes) ? parsed.baloes : []).map(normalizarBalao).filter((b: any) => precisaTraduzir(b, e));
  const termos = (Array.isArray(parsed.termos) ? parsed.termos : [])
    .map((t: any) => ({ original: String(t?.original || "").trim().slice(0, 60), traducao: String(t?.traducao || "").trim().slice(0, 60) }))
    .filter((t: any) => t.original && t.traducao && !/[=\n]/.test(t.original + t.traducao))
    .slice(0, 12);
  return { baloes, termos };
}

async function provedorDo(userId: string) {
  const { data } = await admin.from("tr_configuracoes").select("provedor").eq("user_id", userId).maybeSingle();
  const pref = data?.provedor || "api";
  const c = await credDo(userId);
  const temChatgpt = !!(c?.refresh_token);
  const temChave = !!(await chaveDo(userId));
  if (pref === "chatgpt" && temChatgpt) return "chatgpt";
  if (pref === "api" && temChave) return "api";
  return temChatgpt ? "chatgpt" : temChave ? "api" : null;
}

// Raciocínio no máximo que o modelo aceita (modelos de raciocínio); se o modelo recusar, tenta o próximo nível.
// "high" é o teto usado: acima disso a resposta passa do tempo limite da função. Se mesmo assim passar,
// o site pede de novo com esforco "medium".
const esforcoAceito = new Map<string, string | null>();
const raciocina = (m: string) => /^(gpt-[5-9]|o\d)/i.test(m);
async function comEsforco<T>(modelo: string, pedido: unknown, fazer: (esforco: string | null) => Promise<T>): Promise<T> {
  const teto = pedido === "medium" || pedido === "low" ? pedido : "high";
  const ordem = !raciocina(modelo) ? [null]
    : esforcoAceito.has(modelo) && esforcoAceito.get(modelo) === null ? [null] : [teto, null];
  let ultimo: unknown;
  for (const e of ordem) {
    try { const r = await fazer(e); esforcoAceito.set(modelo, e); return r; }
    catch (err) {
      ultimo = err;
      const tipo = (err as ErroIA).tipo;
      if (!e || (tipo && tipo !== "pedido") || !/reasoning|effort|unsupported|not supported/i.test((err as Error).message)) throw err;
    }
  }
  throw ultimo;
}

// Modelos da conta do ChatGPT (com nome, descrição, se lê imagem, se vai ser aposentado...), guardados 30 min.
const modelosCache = new Map<string, { quando: number; mapa: Map<string, any> }>();
async function modelosChatGPT(userId: string, novo = false) {
  const c = modelosCache.get(userId);
  if (c && !novo && Date.now() - c.quando < 30 * 60 * 1000) return c.mapa;
  const tk = await tokenChatGPT(userId);
  const dados = await openaiJson(tk, "/models", {}, "chatgpt", 20_000);
  const mapa = new Map<string, any>();
  const lista: any[] = Array.isArray(dados.models) ? dados.models : (dados.data || []).map((m: any) => ({ ...m, slug: m?.id }));
  for (const m of lista) if (m?.slug) mapa.set(m.slug, m);
  modelosCache.set(userId, { quando: Date.now(), mapa });
  return mapa;
}
// Detalhe da imagem: "original" (resolução cheia: lê melhor letra pequena) quando o modelo aceita.
const semOriginal = new Set<string>();
async function detalheImagem(userId: string, modelo: string) {
  if (semOriginal.has(modelo)) return "high";
  try { return (await modelosChatGPT(userId)).get(modelo)?.supports_image_detail_original ? "original" : "high"; }
  catch { return "high"; }
}

// Pergunta ao modelo (plano do ChatGPT ou chave de API) com texto + imagens. Devolve o texto da resposta.
async function perguntarModelo(userId: string, provedor: string, modelo: string, sistema: string, pedido: string, imagens: string[], esforcoPedido: unknown = null) {
  if (provedor === "chatgpt") {
    let detalhe = imagens.length ? await detalheImagem(userId, modelo) : "high";
    return await comEsforco(modelo, esforcoPedido, async (esforco) => {
      const corpo = () => {
        const c: Record<string, unknown> = {
          model: modelo,
          instructions: sistema,
          input: [{ role: "user", content: [
            { type: "input_text", text: pedido },
            ...imagens.map((url) => ({ type: "input_image", image_url: url, detail: detalhe })),
          ] }],
        };
        if (esforco) c.reasoning = { effort: esforco };
        return c;
      };
      const enviar = async () => {
        let tk = await tokenChatGPT(userId);
        try { return (await responsesStream(tk, corpo())).texto; }
        catch (err) {
          if ((err as ErroIA).status !== 401) throw err;
          tk = await tokenChatGPT(userId, true); // token recusado: renova e tenta uma vez
          return (await responsesStream(tk, corpo())).texto;
        }
      };
      try { return await enviar(); }
      catch (err) {
        if (detalhe !== "original" || (err as ErroIA).codigo !== "detail") throw err;
        semOriginal.add(modelo);
        detalhe = "high";
        return await enviar();
      }
    });
  }
  const chave = await chaveDo(userId);
  if (!chave) throw new ErroIA("Salve uma chave de API ou conecte o ChatGPT na aba Conexão IA.", "fatal", 400, "sem_chave");
  return await comEsforco(modelo, esforcoPedido, async (esforco) => {
    const corpo: Record<string, unknown> = {
      model: modelo,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: sistema },
        { role: "user", content: [
          { type: "text", text: pedido },
          ...imagens.map((url) => ({ type: "image_url", image_url: { url, detail: "high" } })),
        ] },
      ],
    };
    if (esforco) corpo.reasoning_effort = esforco;
    const resposta = await openaiJson(chave, "/chat/completions", { method: "POST", body: JSON.stringify(corpo) }, "api");
    return resposta?.choices?.[0]?.message?.content || "{}";
  });
}

// ---------- redesenho da arte (IA de imagem) ----------
const PROMPT_REPINTAR = `This is a crop of a comic/manhwa page. Inside the masked (transparent) area there is lettering (speech text or sound effects) drawn over the artwork.
Remove ALL lettering in the masked area and repaint the artwork that was underneath, continuing exactly the surrounding drawing: same line art, colors, shading, gradients, screentone, hair strands, clothing folds and background texture.
Do not add any text, letters, numbers, speech bubbles, logos or new objects. Do not change anything outside the masked area. Keep the same art style and resolution.`;
// imagem vermelha 32x32 usada no "Testar conexão" (confere se o modelo lê imagens)
const IMAGEM_TESTE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAALElEQVR42u3NMQEAMAgAIF0Gb/uHMsxK6AcFyKmOSy+OCQQCgUAgEAgEgi0fWVQBTnN+P0sAAAAASUVORK5CYII=";
const dataParaBytes = (u: string) => Uint8Array.from(atob(u.slice(u.indexOf(",") + 1)), (c) => c.charCodeAt(0));
let modeloImagemCache: string | null = null;
async function modeloImagemApi(chave: string) {
  if (modeloImagemCache) return modeloImagemCache;
  try {
    const d = await openaiJson(chave, "/models");
    const ids: string[] = (d.data || []).map((m: any) => m.id).filter((id: string) => /^gpt-image-\d/.test(id) && !/mini/.test(id));
    ids.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    modeloImagemCache = ids[0] || "gpt-image-1";
  } catch { modeloImagemCache = "gpt-image-1"; }
  return modeloImagemCache;
}
async function repintarApi(chave: string, imagem: string, mascara: string, prompt: string) {
  const modelo = await modeloImagemApi(chave);
  const tipo = imagem.slice(5, imagem.indexOf(";")) || "image/png";
  const tentar = async (fidelidade: boolean) => {
    const fd = new FormData();
    fd.append("model", modelo);
    fd.append("image", new Blob([dataParaBytes(imagem)], { type: tipo }), tipo === "image/png" ? "pagina.png" : "pagina.jpg");
    fd.append("mask", new Blob([dataParaBytes(mascara)], { type: "image/png" }), "mascara.png");
    fd.append("prompt", prompt);
    fd.append("quality", "high");
    fd.append("size", "auto");
    fd.append("n", "1");
    if (fidelidade) fd.append("input_fidelity", "high");
    const r = await buscar(`${OPENAI}/images/edits`, { method: "POST", headers: { Authorization: `Bearer ${chave}` }, body: fd }, 130_000);
    const d = await lerResposta(r);
    if (!r.ok) throw erroOpenAI(r.status, d, "api");
    const b64 = d?.data?.[0]?.b64_json;
    if (!b64) throw new ErroIA("A IA de imagem não devolveu imagem. O site tenta de novo.", "temporario", 502, "sem_resultado");
    return b64 as string;
  };
  try { return await tentar(true); }
  catch (e) { if (/input_fidelity/i.test((e as Error).message)) return await tentar(false); throw e; }
}
// Pelo plano do ChatGPT a OpenAI hoje recusa a ferramenta de imagem (só com chave de API).
// Fica aqui para o dia em que liberar; enquanto isso, a resposta "indisponivel" é lembrada por 6 h.
const semImagemAte = new Map<string, number>();
async function repintarChatGPT(userId: string, modelo: string, imagem: string, mascara: string, prompt: string) {
  if ((semImagemAte.get(userId) || 0) > Date.now()) throw new ErroIA(SEM_IMAGEM, "indisponivel", 409, "sem_imagem");
  const corpo = (fidelidade: boolean) => ({
    model: modelo,
    instructions: "You edit comic pages. Always answer by calling the image generation tool with the edited image.",
    input: [{ role: "user", content: [{ type: "input_text", text: prompt }, { type: "input_image", image_url: imagem }] }],
    tools: [{ type: "image_generation", quality: "high", size: "auto", output_format: "png", input_image_mask: { image_url: mascara }, ...(fidelidade ? { input_fidelity: "high" } : {}) }],
    tool_choice: { type: "image_generation" },
  });
  const enviar = async (fidelidade: boolean) => {
    let tk = await tokenChatGPT(userId);
    try { return await responsesStream(tk, corpo(fidelidade)); }
    catch (err) {
      if ((err as ErroIA).status !== 401) throw err;
      tk = await tokenChatGPT(userId, true);
      return await responsesStream(tk, corpo(fidelidade));
    }
  };
  let r;
  try {
    try { r = await enviar(true); }
    catch (e) { if (/input_fidelity/i.test((e as Error).message)) r = await enviar(false); else throw e; }
  } catch (e) {
    if ((e as ErroIA).tipo === "indisponivel") semImagemAte.set(userId, Date.now() + 6 * 3600_000);
    throw e;
  }
  if (!r.imagem) throw new ErroIA("A IA de imagem não devolveu imagem. O site tenta de novo.", "temporario", 502, "sem_resultado");
  return r.imagem;
}

// A conta consegue redesenhar a arte? Com chave de API, sim. Pelo plano do ChatGPT: pergunta à OpenAI
// de graça (a ferramenta de imagem vai no pedido, mas o modelo é proibido de usá-la) e lembra por 6 h.
const sondaImagem = new Map<string, { ate: number; r: { ok: boolean | null; via: string | null; detalhe: string } }>();
async function capacidadeImagem(userId: string, provedor: string | null, modelo: string) {
  if (await chaveDo(userId)) return { ok: true, via: "api", detalhe: "Redesenho da arte disponível pela chave de API (a OpenAI cobra por imagem)." };
  if (provedor !== "chatgpt") return { ok: false, via: null, detalhe: "Conecte uma conta para usar a IA de imagem." };
  const guardado = sondaImagem.get(userId);
  if (guardado && guardado.ate > Date.now()) return guardado.r;
  let r: { ok: boolean | null; via: string | null; detalhe: string };
  try {
    const tk = await tokenChatGPT(userId);
    await responsesStream(tk, {
      model: modelo,
      instructions: "Responda só OK.",
      input: [{ role: "user", content: [{ type: "input_text", text: "OK" }] }],
      tools: [{ type: "image_generation" }],
      tool_choice: "none",
    }, 30_000);
    r = { ok: true, via: "chatgpt", detalhe: "Redesenho da arte disponível pela conta do ChatGPT." };
  } catch (e) {
    if ((e as ErroIA).tipo !== "indisponivel") return { ok: null, via: null, detalhe: `Não deu para conferir a IA de imagem agora: ${(e as Error).message}` };
    r = { ok: false, via: null, detalhe: SEM_IMAGEM };
  }
  sondaImagem.set(userId, { ate: Date.now() + 6 * 3600_000, r });
  if (r.ok === false) semImagemAte.set(userId, Date.now() + 6 * 3600_000);
  return r;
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
  const { data: existe } = await admin.from("tr_obras").select("id, titulo").eq("user_id", userId).eq("fonte_url", d.fonte_url).maybeSingle();
  if (existe) {
    if (atualizar) await admin.from("tr_obras").update(d).eq("id", existe.id);
    return { obra_id: existe.id, criada: false };
  }
  const { data: cfg } = await admin.from("tr_configuracoes").select("idioma_destino").eq("user_id", userId).maybeSingle();
  const { data: nova, error } = await admin.from("tr_obras")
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
  const { data: cap } = await admin.from("tr_capitulos").select("id, obra_id, user_id").eq("id", capId).maybeSingle();
  if (!cap || cap.user_id !== userId) return json({ erro: "Capítulo não encontrado." }, 404);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length < 100 || bytes.length > 20 * 1024 * 1024) return json({ erro: "Imagem vazia ou grande demais." }, 400);
  const path = `${userId}/${cap.obra_id}/${cap.id}/${String(ordem).padStart(3, "0")}-${crypto.randomUUID().slice(0, 8)}.${EXT[tipo]}`;
  const { error: e1 } = await admin.storage.from("obras").upload(path, bytes, { contentType: tipo, upsert: true });
  if (e1) throw e1;
  const { data: antiga } = await admin.from("tr_paginas").select("original_path, traduzida_path").eq("capitulo_id", cap.id).eq("ordem", ordem).maybeSingle();
  const { error: e2 } = await admin.from("tr_paginas").upsert({
    capitulo_id: cap.id, user_id: userId, ordem, original_path: path, traduzida_path: null,
    status: "pendente", baloes: [], erro: null, retoques: [], ignorados: [], manual: false, updated_at: new Date().toISOString(),
  }, { onConflict: "capitulo_id,ordem" });
  if (e2) throw e2;
  const velhos = [antiga?.original_path, antiga?.traduzida_path].filter(Boolean) as string[];
  if (velhos.length) await admin.storage.from("obras").remove(velhos);
  return json({ ok: true });
}

// ---------- links públicos (JSON im1, im2…) ----------
// Cada página tem um caminho fixo no bucket público; republicar troca o arquivo e mantém o link.
// O "?v=" muda quando a tradução muda, para ninguém ficar com a imagem antiga em cache.
const PUBLICAS = "publicas";
const PRIVADO = "obras";
function versao(txt: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < txt.length; i++) { h ^= txt.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}
const linkPublico = (path: string, origem: string) =>
  `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/${PUBLICAS}/${path}?v=${versao(origem)}`;
const extDe = (path: string) => (path.match(/\.([a-z0-9]+)$/i)?.[1] || "jpg").toLowerCase();
// Só mexe em arquivos da pasta da própria conta (os caminhos ficam em tabelas que o usuário pode editar).
function daConta(path: unknown, userId: string): string {
  const p = String(path || "");
  if (!p.startsWith(`${userId}/`) || p.includes("..")) throw new Error("Arquivo de outra conta: atualize a página e tente de novo.");
  return p;
}
// Capa de fora: só https público (nada de endereço interno), sem seguir redirecionamentos.
function linkExternoSeguro(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/i.test(u.hostname) && !u.hostname.endsWith(".internal");
  } catch { return false; }
}

async function emParalelo<T>(tarefas: (() => Promise<T>)[], limite: number): Promise<T[]> {
  const res: T[] = new Array(tarefas.length);
  let i = 0;
  const trabalhar = async () => { while (i < tarefas.length) { const k = i++; res[k] = await tarefas[k](); } };
  await Promise.all(Array.from({ length: Math.min(limite, tarefas.length) }, trabalhar));
  return res;
}

async function copiarParaPublico(origem: string, destino: string) {
  await admin.storage.from(PUBLICAS).remove([destino]);
  const { error } = await admin.storage.from(PRIVADO).copy(origem, destino, { destinationBucket: PUBLICAS });
  if (!error) return;
  // plano B: baixa do bucket privado e envia ao público
  const { data: blob, error: e2 } = await admin.storage.from(PRIVADO).download(origem);
  if (e2 || !blob) throw new Error(`Não consegui publicar ${origem.split("/").pop()}: ${error.message}`);
  const { error: e3 } = await admin.storage.from(PUBLICAS).upload(destino, blob, { contentType: blob.type || "image/jpeg", upsert: true });
  if (e3) throw new Error(`Não consegui publicar ${origem.split("/").pop()}: ${e3.message}`);
}

// Copia as páginas do capítulo para o bucket público (só as que mudaram) e devolve os links em ordem.
async function publicarCapitulo(userId: string, capId: string, usarOriginal = false) {
  const { data: cap } = await admin.from("tr_capitulos").select("id, user_id, obra_id, numero, titulo").eq("id", capId).maybeSingle();
  if (!cap || cap.user_id !== userId) throw new Error("Capítulo não encontrado.");
  const { data: pgs, error } = await admin.from("tr_paginas")
    .select("id, ordem, original_path, traduzida_path, publica_path, publica_origem").eq("capitulo_id", capId).order("ordem");
  if (error) throw error;
  if (!pgs?.length) throw new Error(`O capítulo ${Number(cap.numero)} não tem páginas.`);
  const faltando = pgs.filter((p) => !p.traduzida_path).map((p) => p.ordem as number);
  if (faltando.length && !usarOriginal) return { cap, faltando, paginas: null as string[] | null };
  const paginas = await emParalelo(pgs.map((p) => async () => {
    const origem = daConta(p.traduzida_path || p.original_path, userId);
    // o link público nunca muda depois de criado (mesmo se a imagem trocar de JPEG para WebP):
    // o Better Mangá continua apontando para ele; o tipo certo vai no arquivo
    const fixo = typeof p.publica_path === "string" && p.publica_path.startsWith(`${userId}/${cap.obra_id}/${cap.id}/${p.id}.`) ? p.publica_path : null;
    const destino = fixo || `${userId}/${cap.obra_id}/${cap.id}/${p.id}.${extDe(origem)}`;
    if (p.publica_origem !== origem || p.publica_path !== destino) {
      await copiarParaPublico(origem, destino);
      if (p.publica_path && p.publica_path !== destino) await admin.storage.from(PUBLICAS).remove([p.publica_path]);
      await admin.from("tr_paginas").update({ publica_path: destino, publica_origem: origem }).eq("id", p.id);
    }
    return linkPublico(destino, origem);
  }), 6);
  return { cap, faltando, paginas };
}

// Capa da obra com link público: a enviada para cá (copiada) ou a de fora (baixada; se não der, o link original).
async function publicarCapa(userId: string, obra: any): Promise<string | null> {
  if (obra.capa_path) {
    const origem = daConta(obra.capa_path, userId);
    const destino = `${userId}/${obra.id}/capa.${extDe(origem)}`;
    if (obra.capa_publica_origem !== origem || !obra.capa_publica) {
      await copiarParaPublico(origem, destino);
      await admin.from("tr_obras").update({ capa_publica: linkPublico(destino, origem), capa_publica_origem: origem }).eq("id", obra.id);
    }
    return linkPublico(destino, origem);
  }
  if (!obra.capa_url) return null;
  if (obra.capa_publica && obra.capa_publica_origem === obra.capa_url) return obra.capa_publica;
  if (!linkExternoSeguro(obra.capa_url)) return null;
  try {
    const r = await fetch(obra.capa_url, { redirect: "manual", signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (Tradutor de Obras)" } });
    const tipo = (r.headers.get("content-type") || "").split(";")[0].trim();
    if (r.ok && EXT[tipo]) {
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length > 100 && bytes.length < 10 * 1024 * 1024) {
        const destino = `${userId}/${obra.id}/capa.${EXT[tipo]}`;
        const { error } = await admin.storage.from(PUBLICAS).upload(destino, bytes, { contentType: tipo, upsert: true });
        if (!error) {
          const link = linkPublico(destino, obra.capa_url);
          await admin.from("tr_obras").update({ capa_publica: link, capa_publica_origem: obra.capa_url }).eq("id", obra.id);
          return link;
        }
      }
    }
  } catch { /* fica com o link de fora */ }
  return obra.capa_url;
}

// ---------- Better Mangá (bettermanga.net) ----------
// O painel do Better Mangá gera o código de ligação; aqui ele fica guardado só no servidor.
const BM_SITE = "https://bettermanga.net";
const BM_RPC = "https://olaqyjeicgopgolgidig.supabase.co/rest/v1/rpc/tradutor_envio";
const BM_CHAVE = "sb_publishable_SJco4f_-TAVlgsJkGNIhNQ_VI40Ubey";

async function bm(codigo: string, acao: string, dados: Record<string, unknown> = {}) {
  let r: Response;
  try {
    r = await fetch(BM_RPC, {
      method: "POST",
      headers: { apikey: BM_CHAVE, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ p_codigo: codigo, p_acao: acao, p_dados: dados }),
      signal: AbortSignal.timeout(25000),
    });
  } catch (e) {
    throw new Error(`Não consegui falar com o Better Mangá (${(e as Error).message}). Tente de novo.`);
  }
  const j = await lerResposta(r);
  if (!r.ok) {
    const msg = String(j?.message || j?.raw || r.statusText);
    if (/desfeita|inválido/i.test(msg)) throw new Error("O Better Mangá não reconheceu a ligação (código revogado ou errado). Ligue de novo em Conexões → Better Mangá.");
    throw new Error(`Better Mangá: ${msg}`);
  }
  return j as any;
}
async function codigoBM(userId: string) {
  const { data } = await admin.from("bettermanga_conexoes").select("codigo").eq("user_id", userId).maybeSingle();
  if (!data?.codigo) throw new Error("Ligue o Better Mangá primeiro (Conexões → Better Mangá).");
  return data.codigo as string;
}
async function obraDoUsuario(userId: string, obraId: unknown) {
  const { data: obra } = await admin.from("tr_obras").select("*").eq("id", String(obraId || "")).maybeSingle();
  if (!obra || obra.user_id !== userId) throw new Error("Obra não encontrada.");
  return obra as any;
}

// ---------- servidor ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let acaoAtual = "";
  const inicio = Date.now();
  try {
    if (req.headers.get("x-token") && (req.headers.get("content-type") || "").startsWith("image/")) return await receberPagina(req);
    const corpo = await req.json().catch(() => ({}));
    const acao = corpo.acao as string;
    acaoAtual = String(acao || "");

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
      const { data: existe } = await admin.from("tr_capitulos").select("id, paginas:tr_paginas(ordem)").eq("obra_id", obra_id).eq("numero", numero).maybeSingle();
      if (existe) {
        const ja = (existe as any).paginas.map((p: any) => p.ordem);
        if (ja.length >= Number(corpo.total || 0) && !corpo.substituir) return json({ obra_id, capitulo_id: existe.id, pular: true, existentes: ja });
        return json({ obra_id, capitulo_id: existe.id, existentes: corpo.substituir ? [] : ja });
      }
      const { data: cap, error } = await admin.from("tr_capitulos")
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
    if (!user) return json({ erro: "Faça login novamente.", tipo: "fatal" }, 401);

    if (acao === "status") {
      const chave = await chaveDo(user.id);
      const c = await credDo(user.id);
      const provedor = await provedorDo(user.id);
      return json({
        conectado: !!provedor,
        provedor,
        final: chave ? chave.slice(-4) : null,
        chave: chave ? { final: chave.slice(-4) } : null,
        chatgpt: c?.refresh_token ? { email: c.email, expira: c.expires_at } : null,
        // conexão que caiu sozinha (para o site explicar o porquê)
        caiu: !c?.refresh_token && c?.desconectado_motivo ? { em: c.desconectado_em, motivo: c.desconectado_motivo, email: c.email } : null,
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
      await admin.from("tr_configuracoes").upsert({ user_id: user.id, provedor, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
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
      await admin.from("tr_configuracoes").upsert({ user_id: user.id, provedor: "chatgpt", updated_at: new Date().toISOString() }, { onConflict: "user_id" });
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
      await admin.from("credenciais_chatgpt").update({
        access_token: null, refresh_token: null, id_token: null, expires_at: null, scopes: null,
        renovando_ate: null, renovar_apos: null, desconectado_em: null, desconectado_motivo: null,
      }).eq("user_id", user.id);
      await admin.from("tr_configuracoes").upsert({ user_id: user.id, provedor: "api", updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      return json({ ok: true, revogado: confirmado });
    }

    if (acao === "listar_modelos") {
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API primeiro." }, 400);
      if (provedor === "chatgpt") {
        const mapa = await modelosChatGPT(user.id, true);
        const visiveis = [...mapa.values()].filter((m: any) => !m.visibility || m.visibility === "list")
          .sort((a: any, b: any) => (Number(a.priority) || 99) - (Number(b.priority) || 99));
        // só modelos que leem imagem servem para traduzir página
        const leImagem = (m: any) => !Array.isArray(m.input_modalities) || m.input_modalities.includes("image");
        const modelos = visiveis.map((m: any) => m.slug);
        const detalhes = visiveis.map((m: any) => ({
          id: m.slug,
          nome: m.display_name || m.slug,
          descricao: String(m.description || "").slice(0, 200),
          le_imagem: leImagem(m),
          trocar_por: m.upgrade?.model || null,
        }));
        const recomendados = visiveis.filter((m: any) => leImagem(m) && !m.upgrade?.model).slice(0, 3).map((m: any) => m.slug);
        return json({ modelos, recomendados, detalhes, provedor });
      }
      const chave = (await chaveDo(user.id))!;
      const dados = await openaiJson(chave, "/models", {}, "api", 20_000);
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
        .from("tr_paginas")
        .select("id, user_id, ordem, original_path, capitulo_id, capitulos:tr_capitulos(numero, obra_id, obras:tr_obras(titulo, tipo, idioma_origem, idioma_destino, glossario, traduzir_placas, traduzir_sfx))")
        .eq("id", corpo.pagina_id)
        .maybeSingle();
      if (e1) throw e1;
      if (!pagina || pagina.user_id !== user.id) return json({ erro: "Página não encontrada." }, 404);

      const { data: cfg } = await admin.from("tr_configuracoes").select("modelo, idioma_destino").eq("user_id", user.id).maybeSingle();
      const cap: any = pagina.capitulos;
      const obra: any = cap?.obras;
      const modelo = String(corpo.modelo || cfg?.modelo || "gpt-4o");
      const destino = String(corpo.idioma_destino || obra?.idioma_destino || cfg?.idioma_destino || "Português (Brasil)");

      const { data: anteriores } = await admin
        .from("tr_paginas").select("ordem, baloes")
        .eq("capitulo_id", pagina.capitulo_id).lt("ordem", pagina.ordem)
        .order("ordem", { ascending: false }).limit(2);
      const contexto = (anteriores || []).reverse()
        .map((p: any) => (p.baloes || []).map((b: any) => `- ${b.original} => ${b.traducao}`).join("\n"))
        .filter(Boolean).join("\n");

      // página longa (webtoon): o site manda um trecho por vez; o resultado só é gravado pelo site no fim
      const recorte = corpo.imagem ? String(corpo.imagem) : null;
      const parte = corpo.parte && Number.isInteger(Number(corpo.parte.i)) && Number.isInteger(Number(corpo.parte.n))
        ? { i: Math.max(1, Number(corpo.parte.i)), n: Math.max(1, Math.min(30, Number(corpo.parte.n))) } : undefined;
      if (recorte && (!/^data:image\/(jpeg|png|webp);base64,/.test(recorte) || recorte.length > 12_000_000)) return json({ erro: "Trecho de imagem inválido." }, 400);
      const extra = corpo.contexto_extra ? String(corpo.contexto_extra).slice(0, 4000) : "";
      // so_ler: só devolve a tradução (o site grava depois, junto com o que foi feito à mão)
      const soLer = corpo.so_ler === true;
      if ((!recorte || parte?.i === 1) && !soLer) await admin.from("tr_paginas").update({ status: "traduzindo", erro: null, updated_at: new Date().toISOString() }).eq("id", pagina.id);

      try {
        let imagem = recorte;
        if (!imagem) {
          const { data: url, error: e2 } = await admin.storage.from("obras").createSignedUrl(daConta(pagina.original_path, user.id), 900);
          if (e2 || !url) throw new Error("Não consegui abrir a imagem original.");
          imagem = url.signedUrl;
        }
        const sistema = promptSistema({
          tipo: obra?.tipo || "manhwa", origem: obra?.idioma_origem || "auto", destino,
          titulo: obra?.titulo || "", glossario: obra?.glossario || "", escopo: escopoDa(obra), parte: recorte ? parte : undefined,
          contexto: [contexto, extra && `(trechos anteriores desta mesma página)\n${extra}`].filter(Boolean).join("\n"),
        });

        const conteudo = await perguntarModelo(user.id, provedor, modelo, sistema, "Traduza todos os textos desta página e devolva só o JSON.", [imagem as string], corpo.esforco);
        const { baloes, termos } = lerBaloes(conteudo, escopoDa(obra));
        if (!recorte && !soLer) {
          await admin.from("tr_paginas").update({
            baloes, modelo, status: "traduzida", erro: null, updated_at: new Date().toISOString(),
          }).eq("id", pagina.id);
        }
        return json({ baloes, termos, modelo, provedor });
      } catch (err) {
        const e = err as ErroIA;
        const msg = e.message || String(err);
        console.error(JSON.stringify({ acao, erro: msg.slice(0, 300), tipo: e.tipo, codigo: e.codigo, ms: Date.now() - inicio, trecho: parte ? `${parte.i}/${parte.n}` : null }));
        if (!soLer) await admin.from("tr_paginas").update({ status: "erro", erro: msg, updated_at: new Date().toISOString() }).eq("id", pagina.id);
        return json({ erro: msg, tipo: e.tipo || "temporario", codigo: e.codigo || "" }, e instanceof ErroIA ? e.status : 502);
      }
    }

    if (acao === "traduzir_balao") {
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API na aba Conexão IA." }, 400);
      const imagem = String(corpo.imagem || "");
      if (!/^data:image\/(jpeg|png|webp);base64,/.test(imagem) || imagem.length > 8_000_000) return json({ erro: "Recorte de imagem inválido." }, 400);
      const { data: pagina } = await admin
        .from("tr_paginas")
        .select("id, user_id, capitulos:tr_capitulos(obras:tr_obras(titulo, tipo, idioma_origem, idioma_destino, glossario, traduzir_placas, traduzir_sfx))")
        .eq("id", corpo.pagina_id).maybeSingle();
      if (!pagina || pagina.user_id !== user.id) return json({ erro: "Página não encontrada." }, 404);
      const { data: cfg } = await admin.from("tr_configuracoes").select("modelo, idioma_destino").eq("user_id", user.id).maybeSingle();
      const obra: any = (pagina.capitulos as any)?.obras;
      const modelo = String(corpo.modelo || cfg?.modelo || "gpt-4o");
      const destino = String(obra?.idioma_destino || cfg?.idioma_destino || "Português (Brasil)");
      const escopo = escopoDa(obra);
      const manual = corpo.manual === true;
      const sistema = promptBalao({
        tipo: obra?.tipo || "manhwa", origem: obra?.idioma_origem || "auto", destino, titulo: obra?.titulo || "",
        glossario: obra?.glossario || "", contexto: corpo.contexto ? String(corpo.contexto).slice(0, 3000) : "", escopo,
        dica: manual ? String(corpo.dica || " ").slice(0, 200) : undefined,
      });
      const conteudo = await perguntarModelo(user.id, provedor, modelo, sistema, "Leia e traduza o texto do meio deste recorte. Responda só o JSON.", [imagem], corpo.esforco);
      const r = lerJson(conteudo);
      const caixaTxt = caixa(r.texto);
      if (r.ignorar === true) return json({ ignorar: true, motivo: String(r.motivo || "não precisa de tradução").slice(0, 200), original: String(r.original || ""), modelo });
      const b = normalizarBalao({ ...r, texto: caixaTxt || [25, 25, 50, 50], area: caixaTxt || [25, 25, 50, 50] });
      // quem marcou à mão decide: efeito sonoro/placa traduzidos mesmo se a obra não traduz esses tipos
      const vale = manual ? !!b.traducao.trim() && semSinais(b.traducao) !== semSinais(b.original) : precisaTraduzir(b, escopo);
      if (!vale) return json({ ignorar: true, motivo: !b.traducao.trim() ? "sem tradução" : b.tipo === "sfx" || b.tipo === "placa" ? `${b.tipo === "sfx" ? "efeito sonoro" : "placa"} (a obra não traduz esse tipo)` : "fica igual traduzido", original: b.original, modelo });
      return json({ ignorar: false, tipo: b.tipo, original: b.original, traducao: b.traducao, texto: caixaTxt ? [b.tx, b.ty, b.tw, b.th] : null, rotacao: b.rotacao || 0, modelo });
    }

    if (acao === "encurtar") {
      // só texto (sem imagem): versões mais curtas das traduções que não couberam no balão
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API na aba Conexão IA." }, 400);
      const textos = (Array.isArray(corpo.textos) ? corpo.textos : []).slice(0, 20).map((t: any) => ({
        original: String(t?.original || "").slice(0, 600),
        traducao: String(t?.traducao || "").slice(0, 600),
        max: Math.max(4, Math.min(400, Math.round(Number(t?.max) || 0))),
      })).filter((t: any) => t.traducao.trim());
      if (!textos.length) return json({ textos: [] });
      const { data: pagina } = await admin.from("tr_paginas")
        .select("id, user_id, capitulos:tr_capitulos(obras:tr_obras(titulo, idioma_destino, glossario))").eq("id", corpo.pagina_id).maybeSingle();
      if (!pagina || pagina.user_id !== user.id) return json({ erro: "Página não encontrada." }, 404);
      const { data: cfg } = await admin.from("tr_configuracoes").select("modelo, idioma_destino").eq("user_id", user.id).maybeSingle();
      const obra: any = (pagina.capitulos as any)?.obras;
      const modelo = String(corpo.modelo || cfg?.modelo || "gpt-4o");
      const destino = String(obra?.idioma_destino || cfg?.idioma_destino || "Português (Brasil)");
      const sistema = `Você é o editor de uma scanlation em ${destino} (obra: "${obra?.titulo || ""}").
As traduções abaixo NÃO couberam no balão. Reescreva cada uma MAIS CURTA, com no máximo o número de caracteres indicado (contando espaços), mantendo o sentido, o tom, a personalidade de quem fala e os nomes.
Pode: trocar palavras por sinônimos menores, tirar repetições e palavras que não fazem falta, juntar frases. Não pode: inventar conteúdo, mudar o que a pessoa quis dizer, trocar nomes do glossário, cortar a frase no meio.
${obra?.glossario ? `\nGlossário obrigatório:\n${obra.glossario}\n` : ""}
Responda APENAS com JSON: {"textos":["versão curta 0","versão curta 1"]} — uma por item, na mesma ordem.`;
      const pedido = textos.map((t: any, i: number) => `${i}. (máx. ${t.max} caracteres) original: ${JSON.stringify(t.original)} | tradução atual (${t.traducao.length} caracteres): ${JSON.stringify(t.traducao)}`).join("\n");
      const conteudo = await perguntarModelo(user.id, provedor, modelo, sistema, pedido, [], corpo.esforco);
      const r = lerJson(conteudo);
      const novos = (Array.isArray(r.textos) ? r.textos : []).map((x: any) => String(x || "").trim());
      // só aceita o que ficou mais curto (senão fica a tradução de antes)
      return json({ textos: textos.map((t: any, i: number) => (novos[i] && novos[i].length < t.traducao.length ? novos[i] : t.traducao)), modelo });
    }

    if (acao === "revisar") {
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API na aba Conexão IA." }, 400);
      const { data: pagina } = await admin
        .from("tr_paginas")
        .select("id, user_id, original_path, traduzida_path, baloes, capitulos:tr_capitulos(obras:tr_obras(idioma_destino, glossario, traduzir_placas, traduzir_sfx))")
        .eq("id", corpo.pagina_id).maybeSingle();
      if (!pagina || pagina.user_id !== user.id) return json({ erro: "Página não encontrada." }, 404);
      if (!pagina.traduzida_path) return json({ erro: "Salve a página traduzida antes de revisar." }, 400);
      const { data: cfg } = await admin.from("tr_configuracoes").select("modelo, idioma_destino").eq("user_id", user.id).maybeSingle();
      const obra: any = (pagina.capitulos as any)?.obras;
      const modelo = String(corpo.modelo || cfg?.modelo || "gpt-4o");
      const { data: u1 } = await admin.storage.from("obras").createSignedUrl(daConta(pagina.original_path, user.id), 900);
      const { data: u2 } = await admin.storage.from("obras").createSignedUrl(daConta(pagina.traduzida_path, user.id), 900);
      if (!u1 || !u2) throw new Error("Não consegui abrir as imagens da página.");
      const sistema = promptRevisao({ destino: obra?.idioma_destino || cfg?.idioma_destino || "Português (Brasil)", glossario: obra?.glossario || "", baloes: (pagina.baloes as any[]) || [], escopo: escopoDa(obra) });
      const conteudo = await perguntarModelo(user.id, provedor, modelo, sistema, "Revise a página traduzida e devolva só o JSON.", [u1.signedUrl, u2.signedUrl], corpo.esforco);
      const r = lerJson(conteudo);
      const problemas = (Array.isArray(r.problemas) ? r.problemas : []).map((p: any) => ({
        balao: Number.isInteger(Number(p.balao)) ? Number(p.balao) : null,
        tipo: String(p.tipo || "outro"),
        descricao: String(p.descricao || "").slice(0, 300),
        correcao: p.correcao ? String(p.correcao).slice(0, 1000) : null,
      }));
      const faltando = (Array.isArray(r.faltando) ? r.faltando : []).map(normalizarBalao).filter((b: any) => precisaTraduzir(b, escopoDa(obra)));
      return json({ ok: !!r.ok && !problemas.length && !faltando.length, nota: Number(r.nota) || null, problemas, faltando, modelo });
    }

    if (acao === "repintar") {
      const provedor = await provedorDo(user.id);
      if (!provedor) return json({ erro: "Conecte sua conta do ChatGPT ou uma chave de API na aba Conexões.", tipo: "fatal" }, 400);
      const imagem = String(corpo.imagem || ""), mascara = String(corpo.mascara || "");
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(imagem) || !/^data:image\/png;base64,/.test(mascara)) return json({ erro: "Imagem ou máscara inválida.", tipo: "pedido" }, 400);
      if (imagem.length > 14_000_000 || mascara.length > 5_000_000) return json({ erro: "Recorte grande demais.", tipo: "pedido" }, 400);
      const dica = corpo.dica ? `\nThe lettering being removed says: ${String(corpo.dica).slice(0, 300)}` : "";
      const prompt = PROMPT_REPINTAR + dica;
      // a IA de imagem só funciona com chave de API: se houver uma, ela é usada mesmo traduzindo pelo ChatGPT
      const chave = await chaveDo(user.id);
      let b64: string;
      if (chave) {
        b64 = await repintarApi(chave, imagem, mascara, prompt);
      } else {
        const { data: cfg } = await admin.from("tr_configuracoes").select("modelo").eq("user_id", user.id).maybeSingle();
        b64 = await repintarChatGPT(user.id, String(corpo.modelo || cfg?.modelo || "gpt-5"), imagem, mascara, prompt);
      }
      return json({ imagem: `data:image/png;base64,${b64}` });
    }

    // a conta consegue redesenhar a arte com a IA de imagem? (o site pergunta antes de tentar)
    if (acao === "capacidade_imagem") {
      const provedor = await provedorDo(user.id);
      const { data: cfg } = await admin.from("tr_configuracoes").select("modelo").eq("user_id", user.id).maybeSingle();
      return json(await capacidadeImagem(user.id, provedor, String(corpo.modelo || cfg?.modelo || "gpt-5")));
    }

    // confere tudo de uma vez: conta, modelo, leitura de imagem e IA de imagem
    if (acao === "testar_conexao") {
      const provedor = await provedorDo(user.id);
      const passos: { id: string; ok: boolean | null; texto: string }[] = [];
      const marcar = (id: string, ok: boolean | null, texto: string) => passos.push({ id, ok, texto });
      const seg = (t0: number) => ((Date.now() - t0) / 1000).toFixed(1).replace(".", ",");
      if (!provedor) {
        const c = await credDo(user.id);
        marcar("conta", false, c?.desconectado_motivo ? `A conexão com o ChatGPT caiu: ${c.desconectado_motivo} Entre de novo.` : "Nenhuma conta conectada: entre com o ChatGPT ou salve uma chave de API.");
        return json({ provedor, passos });
      }
      const { data: cfg } = await admin.from("tr_configuracoes").select("modelo").eq("user_id", user.id).maybeSingle();
      const modelo = String(corpo.modelo || cfg?.modelo || "gpt-4o");
      if (provedor === "chatgpt") {
        try {
          const t0 = Date.now();
          await tokenChatGPT(user.id);
          const c = await credDo(user.id);
          marcar("conta", true, `Conta do ChatGPT conectada${c?.email ? ` (${c.email})` : ""} — acesso conferido em ${seg(t0)} s; ele se renova sozinho.`);
        } catch (e) {
          marcar("conta", false, (e as Error).message);
          return json({ provedor, modelo, passos });
        }
        try {
          const m = (await modelosChatGPT(user.id, true)).get(modelo);
          if (!m) marcar("modelo", false, `O modelo ${modelo} não aparece na sua conta. Escolha outro em “Modelo de tradução”.`);
          else if (Array.isArray(m.input_modalities) && !m.input_modalities.includes("image")) marcar("modelo", false, `O modelo ${modelo} não lê imagens: escolha outro.`);
          else if (m.upgrade?.model) marcar("modelo", null, `O modelo ${modelo} vai ser aposentado pela OpenAI; troque para ${m.upgrade.model}.`);
        } catch { /* a lista não é essencial */ }
      } else {
        marcar("conta", true, "Chave de API salva.");
      }
      try {
        const t0 = Date.now();
        const r = lerJson(await perguntarModelo(user.id, provedor, modelo, "Responda só com JSON.", 'Devolva exatamente {"ok":true}', [], "low"));
        marcar("texto", r.ok === true, `O modelo ${modelo} respondeu em ${seg(t0)} s.`);
      } catch (e) {
        marcar("texto", false, `O modelo ${modelo} não respondeu: ${(e as Error).message}`);
        return json({ provedor, modelo, passos });
      }
      try {
        const t0 = Date.now();
        const r = lerJson(await perguntarModelo(user.id, provedor, modelo, "Responda só com JSON.", 'Qual é a cor desta imagem? Devolva {"cor":"nome da cor em português"}', [IMAGEM_TESTE], "low"));
        const cor = String(r.cor || "");
        const certo = /vermelh|red/i.test(cor);
        marcar("leitura", certo, certo ? `Lê imagens: ok (${seg(t0)} s).` : `Leu a imagem, mas respondeu “${cor.slice(0, 40)}” (esperado: vermelho).`);
      } catch (e) {
        marcar("leitura", false, `Não conseguiu ler imagem: ${(e as Error).message}`);
      }
      const cap = await capacidadeImagem(user.id, provedor, modelo);
      marcar("arte", cap.ok, cap.detalhe);
      return json({ provedor, modelo, passos });
    }

    if (acao === "publicar_capitulo") {
      const r = await publicarCapitulo(user.id, String(corpo.capitulo_id || ""), !!corpo.usar_original);
      if (!r.paginas) return json({ ok: false, faltando: r.faltando, numero: Number(r.cap.numero) });
      const links = Object.fromEntries(r.paginas.map((u, i) => [`im${i + 1}`, u]));
      return json({ ok: true, numero: Number(r.cap.numero), titulo: r.cap.titulo, paginas: r.paginas, json: links, faltando: r.faltando });
    }

    if (acao === "bettermanga_ligar") {
      const codigo = String(corpo.codigo || "").trim();
      if (!/^bm_[0-9a-f]{64}$/.test(codigo)) return json({ erro: "Código inválido. No painel do Better Mangá, abra Tradutor de Obras e toque em Ligar ao Tradutor." }, 400);
      const s = await bm(codigo, "status");
      if (!s.ok) return json({ erro: s.erro || "O Better Mangá recusou o código." }, 400);
      const { error } = await admin.from("bettermanga_conexoes")
        .upsert({ user_id: user.id, codigo, admin: s.admin || null, conectado_em: new Date().toISOString() });
      if (error) throw error;
      return json({ ok: true, admin: s.admin, obras: s.obras, site: BM_SITE });
    }

    if (acao === "bettermanga_status") {
      const { data: c } = await admin.from("bettermanga_conexoes").select("codigo, admin, conectado_em").eq("user_id", user.id).maybeSingle();
      if (!c) return json({ ligado: false, site: BM_SITE });
      try {
        const s = await bm(c.codigo, "status");
        if (!s.ok) throw new Error(s.erro);
        return json({ ligado: true, admin: s.admin || c.admin, obras: s.obras, capitulos: s.capitulos, desde: c.conectado_em, site: BM_SITE });
      } catch (e) {
        return json({ ligado: true, problema: (e as Error).message, admin: c.admin, desde: c.conectado_em, site: BM_SITE });
      }
    }

    if (acao === "bettermanga_desligar") {
      const { data: c } = await admin.from("bettermanga_conexoes").select("codigo").eq("user_id", user.id).maybeSingle();
      if (c?.codigo) await bm(c.codigo, "desligar").catch(() => null);
      await admin.from("bettermanga_conexoes").delete().eq("user_id", user.id);
      return json({ ok: true });
    }

    if (acao === "bettermanga_obra") {
      const codigo = await codigoBM(user.id);
      const obra = await obraDoUsuario(user.id, corpo.obra_id);
      const r = await bm(codigo, "consultar", { obra: obra.id });
      if (!r.ok) return json({ erro: r.erro }, 400);
      if (!r.serie && obra.bettermanga_serie) {
        // a obra foi apagada (ou desligada) lá: esquece o link antigo
        await admin.from("tr_obras").update({ bettermanga_serie: null, bettermanga_slug: null }).eq("id", obra.id);
      }
      return json({ ...r, site: BM_SITE });
    }

    if (acao === "bettermanga_buscar") {
      const codigo = await codigoBM(user.id);
      const busca = String(corpo.busca || "").trim().slice(0, 100);
      if (busca.length < 2) return json({ ok: true, obras: [] });
      const r = await bm(codigo, "buscar", { busca });
      if (!r.ok) return json({ erro: r.erro }, 400);
      return json(r);
    }

    if (acao === "bettermanga_enviar_obra") {
      const codigo = await codigoBM(user.id);
      const obra = await obraDoUsuario(user.id, corpo.obra_id);
      const d = corpo.dados || {};
      const capa = await publicarCapa(user.id, obra);
      const r = await bm(codigo, "obra", {
        obra: obra.id,
        serie: corpo.serie_id ? String(corpo.serie_id) : null,
        atualizar: !!corpo.atualizar,
        titulo: String(d.titulo || obra.titulo || "").trim().slice(0, 200),
        alternativos: String(d.alternativos ?? obra.titulo_alternativo ?? "").slice(0, 1000),
        sinopse: String(d.sinopse ?? obra.descricao ?? "").slice(0, 5000),
        capa,
        tipo: d.tipo || null,
        status: d.status || null,
        generos: Array.isArray(d.generos) ? d.generos.slice(0, 20).map((g: unknown) => String(g).slice(0, 40)) : [],
      });
      if (r.conflito) return json({ ok: false, conflito: r.conflito, motivo: r.erro });
      if (!r.ok) return json({ erro: r.erro }, 400);
      await admin.from("tr_obras").update({ bettermanga_serie: r.serie.id, bettermanga_slug: r.serie.slug, bettermanga_em: new Date().toISOString() }).eq("id", obra.id);
      return json({ ...r, site: BM_SITE });
    }

    if (acao === "bettermanga_enviar_capitulo") {
      const codigo = await codigoBM(user.id);
      const p = await publicarCapitulo(user.id, String(corpo.capitulo_id || ""), !!corpo.usar_original);
      if (!p.paginas) return json({ ok: false, faltando: p.faltando, numero: Number(p.cap.numero) });
      const r = await bm(codigo, "capitulos", {
        obra: p.cap.obra_id, publicar: !!corpo.publicar, substituir: !!corpo.substituir,
        capitulos: [{ numero: Number(p.cap.numero), titulo: p.cap.titulo || null, paginas: p.paginas }],
      });
      if (!r.ok) return json({ erro: r.erro }, 400);
      if (r.adicionados || r.atualizados) {
        await admin.from("tr_capitulos").update({ bettermanga_em: new Date().toISOString(), bettermanga_paginas: p.paginas.length }).eq("id", p.cap.id);
      }
      return json({ ...r, numero: Number(p.cap.numero), paginas: p.paginas.length, site: BM_SITE });
    }

    return json({ erro: "Ação desconhecida." }, 400);
  } catch (err) {
    const e = err as ErroIA;
    const msg = e?.message || String(err);
    // aparece nos logs da função (sem tokens): ajuda a achar o que falhou
    console.error(JSON.stringify({ acao: acaoAtual, erro: msg.slice(0, 300), tipo: e?.tipo || null, codigo: e?.codigo || null, ms: Date.now() - inicio }));
    if (err instanceof ErroIA) return json({ erro: msg, tipo: e.tipo, codigo: e.codigo }, e.status);
    return json({ erro: msg }, 500);
  }
});
