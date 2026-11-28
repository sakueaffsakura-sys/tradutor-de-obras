// Extensão Comix ZIP: botão flutuante no comix.to que baixa os capítulos em ZIP/CBZ.
(() => {
  if (window.__COMIX_ZIP) return;
  window.__COMIX_ZIP = true;
  const C = globalThis.TDOCore;

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:2147483647";
  const raiz = host.attachShadow({ mode: "open" });
  raiz.innerHTML = `
  <style>
    *{box-sizing:border-box;font-family:system-ui,-apple-system,Roboto,sans-serif}
    .fab{width:54px;height:54px;border-radius:50%;border:0;background:#ff4d5e;color:#fff;font-size:24px;font-weight:800;box-shadow:0 4px 18px #000a}
    .p{position:fixed;left:0;right:0;bottom:0;margin:0 auto;max-width:520px;background:#1f1d25;color:#f2eee6;border:2px solid #ff4d5e;border-bottom:0;border-radius:16px 16px 0 0;padding:12px 14px 14px;box-shadow:0 -6px 30px #000a;max-height:80vh;display:flex;flex-direction:column;gap:8px}
    .p[hidden]{display:none}
    .topo{display:flex;align-items:center;justify-content:space-between}
    .topo b{font-size:15px}.x{background:none;border:0;color:#a39fae;font-size:24px}
    .sub{color:#a39fae;font-size:12px;margin:0}
    button.b{background:#2a2731;color:#f2eee6;border:2px solid #3a3644;border-radius:10px;padding:9px 12px;font-weight:600;font-size:14px}
    button.p1{background:#ff4d5e;border-color:#ff4d5e;color:#fff}
    button:disabled{opacity:.5}
    .linha{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
    .lista{overflow:auto;max-height:32vh;display:flex;flex-direction:column;gap:2px;background:#111014;border-radius:10px;padding:6px}
    .lista label{display:flex;gap:8px;align-items:center;font-size:13px;padding:4px}
    .lista small{color:#a39fae}
    input[type=number]{width:70px;background:#111014;color:#fff;border:2px solid #3a3644;border-radius:8px;padding:6px}
    input[type=checkbox]{width:18px;height:18px;accent-color:#ff4d5e}
    .log{background:#111014;border-radius:10px;padding:8px;font-size:12px;max-height:22vh;overflow:auto;white-space:pre-wrap;color:#cfcad8}
    .log:empty{display:none}
  </style>
  <button class="fab" title="Baixar em ZIP">⬇</button>
  <div class="p" hidden>
    <div class="topo"><b>⬇ Comix ZIP</b><button class="x" title="Fechar">×</button></div>
    <div class="conteudo"></div>
    <div class="log"></div>
  </div>`;
  document.documentElement.append(host);

  const $ = (s) => raiz.querySelector(s);
  const painel = $(".p"), fab = $(".fab"), conteudo = $(".conteudo"), caixaLog = $(".log");
  let ocupado = false, parado = false, ultima = null, caps = [];

  const log = (txt, substituir = false) => {
    if (substituir && ultima) ultima.textContent = txt;
    else { ultima = document.createElement("div"); ultima.textContent = txt; caixaLog.append(ultima); }
    if (!substituir) ultima = null;
    caixaLog.scrollTop = caixaLog.scrollHeight;
  };
  const logFixo = (t) => { ultima = null; log(t); };

  fab.onclick = () => { montar(); painel.hidden = false; fab.hidden = true; };
  $(".x").onclick = () => {
    if (ocupado && !confirm("Parar o download e fechar?")) return;
    parado = true; painel.hidden = true; fab.hidden = false;
  };

  async function rodar(urls, seguir = 0) {
    if (ocupado) return;
    ocupado = true; parado = false;
    conteudo.querySelectorAll("button.acao").forEach((b) => (b.disabled = true));
    const parar = document.createElement("button");
    parar.className = "b"; parar.textContent = "■ Parar";
    parar.onclick = () => { parado = true; parar.disabled = true; logFixo("Parando…"); };
    conteudo.append(parar);
    try {
      await C.baixarZip(urls, { seguir, log, parar: () => parado, umPorCapitulo: !!$(".umpor")?.checked, limiteMB: Number($(".limite")?.value) || 300 });
    } catch (e) { logFixo("✖ " + e.message); }
    parar.remove();
    ocupado = false;
    conteudo.querySelectorAll("button.acao").forEach((b) => (b.disabled = false));
  }

  const opcoes = `
    <label class="sub"><input type="checkbox" class="umpor"> um arquivo por capítulo (CBZ)</label>
    <label class="sub">dividir o ZIP a cada <input type="number" class="limite" min="50" max="1500" value="300"> MB</label>`;

  function montar() {
    if (ocupado) return;
    const tipo = C.tipoPagina();
    const s = C.lerSync();
    if (tipo === "capitulo") {
      const numero = s.number ?? C.numeroDaUrl(location.href);
      conteudo.innerHTML = `
        <p class="sub"><b style="color:#fff"></b> · Capítulo ${numero}</p>
        <div class="linha"><button class="b p1 acao" data-a="um">⬇ Baixar este capítulo</button></div>
        <div class="linha"><button class="b acao" data-a="seguir">⬇ Este + próximos</button><input type="number" class="qtd" min="1" max="500" value="10"><span class="sub">capítulos</span></div>
        ${opcoes}`;
      conteudo.querySelector("b").textContent = s.name || document.title;
    } else if (tipo === "obra") {
      conteudo.innerHTML = `
        <p class="sub"><b style="color:#fff"></b></p>
        <p class="sub">Capítulos desta lista (troque a página da lista no site e toque em “Atualizar”):</p>
        <div class="linha"><button class="b acao" data-a="todos">Todos</button><button class="b acao" data-a="nenhum">Nenhum</button><button class="b acao" data-a="atualizar">Atualizar</button></div>
        <div class="lista"></div>
        <div class="linha"><button class="b p1 acao" data-a="marcados">⬇ Baixar marcados</button></div>
        <p class="sub">Para baixar a obra inteira: abra o capítulo 1 e use “Este + próximos”.</p>
        ${opcoes}`;
      conteudo.querySelector("b").textContent = s.name || (document.querySelector(".mpage__title")?.textContent || "").trim();
      desenharLista();
    } else {
      conteudo.innerHTML = `<p class="sub">Abra a página de uma obra ou de um capítulo para baixar.</p>`;
    }
  }

  function desenharLista() {
    const lista = conteudo.querySelector(".lista");
    if (!lista) return;
    caps = C.capitulosVisiveis();
    lista.replaceChildren();
    if (!caps.length) { lista.innerHTML = `<small>Nenhum capítulo visível. Role até a lista de capítulos.</small>`; return; }
    for (const c of caps) {
      const l = document.createElement("label");
      const chk = document.createElement("input");
      chk.type = "checkbox"; chk.checked = c.marcado;
      chk.onchange = () => (c.marcado = chk.checked);
      const g = document.createElement("small");
      g.textContent = c.grupo ? ` · ${c.grupo}` : "";
      l.append(chk, `Cap. ${c.numero}`, g);
      lista.append(l);
    }
  }

  conteudo.addEventListener("click", (ev) => {
    const a = ev.target?.dataset?.a;
    if (!a || ocupado) return;
    const qtd = () => Math.max(1, Math.min(500, Number(conteudo.querySelector(".qtd")?.value) || 1));
    if (a === "um") rodar([location.href.split("#")[0]]);
    if (a === "seguir") rodar([location.href.split("#")[0]], qtd());
    if (a === "atualizar") desenharLista();
    if (a === "todos" || a === "nenhum") {
      caps.forEach((c) => (c.marcado = a === "todos"));
      conteudo.querySelectorAll(".lista input").forEach((i) => (i.checked = a === "todos"));
    }
    if (a === "marcados") {
      const urls = caps.filter((c) => c.marcado).sort((x, y) => x.numero - y.numero).map((c) => c.url);
      if (!urls.length) return logFixo("Marque pelo menos um capítulo.");
      rodar(urls);
    }
  });
})();
