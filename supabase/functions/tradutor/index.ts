// Função do servidor: conexão com a OpenAI e tradução das páginas.
// Ações (POST JSON { acao, ... }):
//   cadastrar        { email, senha }            -> cria conta já confirmada
//   status                                        -> { conectado, final }
//   salvar_chave     { chave }                    -> testa e guarda a chave
//   remover_chave
//   listar_modelos                                -> { modelos: [...] }
//   traduzir         { pagina_id, modelo?, idioma_destino? } -> { baloes }
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const OPENAI = "https://api.openai.com/v1";

async function openai(chave: string, caminho: string, init: RequestInit = {}) {
  const r = await fetch(OPENAI + caminho, {
    ...init,
    headers: { Authorization: `Bearer ${chave}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const texto = await r.text();
  let dados: any = null;
  try { dados = JSON.parse(texto); } catch { dados = { raw: texto }; }
  if (!r.ok) {
    const msg = dados?.error?.message || texto || `HTTP ${r.status}`;
    throw new Error(`OpenAI (${r.status}): ${msg}`);
  }
  return dados;
}

async function chaveDo(userId: string) {
  const { data } = await admin.from("chaves_api").select("openai_key").eq("user_id", userId).maybeSingle();
  return data?.openai_key as string | undefined;
}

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

Tarefa: encontre TODO texto da imagem (balões de fala, pensamentos, caixas de narração, placas e onomatopeias) e traduza.
Regras de tradução:
- Tradução natural e fluida, como uma scan de qualidade; mantenha o tom, a personalidade e as gírias de cada personagem.
- Não traduza literalmente; adapte expressões e piadas. Mantenha nomes próprios como estão (ou como no glossário).
- Onomatopeias: adapte para o idioma de destino de forma curta.
- Junte numa só entrada o texto que estiver dentro do mesmo balão.
${o.glossario ? `\nGlossário obrigatório (use exatamente estes termos):\n${o.glossario}\n` : ""}${o.contexto ? `\nContexto das páginas anteriores deste capítulo (para manter coerência):\n${o.contexto}\n` : ""}
Coordenadas: para cada texto, dê a caixa que cobre a área de texto dentro do balão, em PORCENTAGEM da largura (x, w) e da altura (y, h) da imagem, de 0 a 100, sendo x,y o canto superior esquerdo.

Responda APENAS com JSON neste formato:
{"baloes":[{"x":10.5,"y":4.2,"w":22,"h":8,"tipo":"fala","original":"texto original","traducao":"texto traduzido"}]}
tipo pode ser: fala, pensamento, narracao, placa, sfx. Ordene na ordem de leitura. Se não houver texto, responda {"baloes":[]}.`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const corpo = await req.json().catch(() => ({}));
    const acao = corpo.acao as string;

    // Cadastro (sem login ainda): cria a conta já confirmada, sem e-mail de confirmação.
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
      return json({ conectado: !!chave, final: chave ? chave.slice(-4) : null });
    }

    if (acao === "salvar_chave") {
      const chave = String(corpo.chave || "").trim();
      if (!chave.startsWith("sk-")) return json({ erro: "A chave da OpenAI começa com sk-" }, 400);
      await openai(chave, "/models"); // testa a chave
      const { error } = await admin.from("chaves_api").upsert({ user_id: user.id, openai_key: chave, updated_at: new Date().toISOString() });
      if (error) throw error;
      return json({ ok: true, final: chave.slice(-4) });
    }

    if (acao === "remover_chave") {
      await admin.from("chaves_api").delete().eq("user_id", user.id);
      return json({ ok: true });
    }

    if (acao === "listar_modelos") {
      const chave = await chaveDo(user.id);
      if (!chave) return json({ erro: "Conecte sua conta da OpenAI primeiro." }, 400);
      const dados = await openai(chave, "/models");
      const ids: string[] = (dados.data || [])
        .map((m: any) => m.id as string)
        .filter((id: string) => /^(gpt-|o\d|chatgpt-)/.test(id) && !EXCLUIR.test(id));
      ids.sort((a, b) => {
        const ra = RECOMENDADOS.indexOf(a), rb = RECOMENDADOS.indexOf(b);
        if (ra !== -1 || rb !== -1) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
        return b.localeCompare(a);
      });
      return json({ modelos: ids, recomendados: RECOMENDADOS.filter((r) => ids.includes(r)) });
    }

    if (acao === "traduzir") {
      const chave = await chaveDo(user.id);
      if (!chave) return json({ erro: "Conecte sua conta da OpenAI na aba Conexão." }, 400);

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

      // contexto: traduções das 2 páginas anteriores do mesmo capítulo
      const { data: anteriores } = await admin
        .from("paginas")
        .select("ordem, baloes")
        .eq("capitulo_id", pagina.capitulo_id)
        .lt("ordem", pagina.ordem)
        .order("ordem", { ascending: false })
        .limit(2);
      const contexto = (anteriores || [])
        .reverse()
        .map((p: any) => (p.baloes || []).map((b: any) => `- ${b.original} => ${b.traducao}`).join("\n"))
        .filter(Boolean)
        .join("\n");

      await admin.from("paginas").update({ status: "traduzindo", erro: null, updated_at: new Date().toISOString() }).eq("id", pagina.id);

      try {
        const { data: url, error: e2 } = await admin.storage.from("obras").createSignedUrl(pagina.original_path, 900);
        if (e2 || !url) throw new Error("Não consegui abrir a imagem original.");

        const resposta = await openai(chave, "/chat/completions", {
          method: "POST",
          body: JSON.stringify({
            model: modelo,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "system",
                content: promptSistema({
                  tipo: obra?.tipo || "manhwa",
                  origem: obra?.idioma_origem || "auto",
                  destino,
                  titulo: obra?.titulo || "",
                  glossario: obra?.glossario || "",
                  contexto,
                }),
              },
              {
                role: "user",
                content: [
                  { type: "text", text: "Traduza todos os textos desta página e devolva o JSON." },
                  { type: "image_url", image_url: { url: url.signedUrl, detail: "high" } },
                ],
              },
            ],
          }),
        });

        const conteudo = resposta?.choices?.[0]?.message?.content || "{}";
        let parsed: any;
        try { parsed = JSON.parse(conteudo); } catch {
          const m = conteudo.match(/\{[\s\S]*\}/);
          parsed = m ? JSON.parse(m[0]) : { baloes: [] };
        }
        const baloes = (Array.isArray(parsed.baloes) ? parsed.baloes : []).map((b: any) => {
          const x = limitar(b.x), y = limitar(b.y);
          return {
            x, y,
            w: limitar(b.w, 1, 100 - x),
            h: limitar(b.h, 1, 100 - y),
            tipo: String(b.tipo || "fala"),
            original: String(b.original || ""),
            traducao: String(b.traducao || ""),
          };
        });

        await admin.from("paginas").update({
          baloes, modelo, status: "traduzida", erro: null, updated_at: new Date().toISOString(),
        }).eq("id", pagina.id);

        return json({ baloes, modelo, uso: resposta.usage || null });
      } catch (err) {
        const msg = (err as Error).message || String(err);
        await admin.from("paginas").update({ status: "erro", erro: msg, updated_at: new Date().toISOString() }).eq("id", pagina.id);
        return json({ erro: msg }, 502);
      }
    }

    return json({ erro: "Ação desconhecida." }, 400);
  } catch (err) {
    return json({ erro: (err as Error).message || String(err) }, 500);
  }
});
