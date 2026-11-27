// Leitor de ZIP/CBZ direto no navegador (sem bibliotecas), lendo só os pedaços necessários do arquivo.

const SIG_EOCD = 0x06054b50, SIG_CD = 0x02014b50, SIG_LOCAL = 0x04034b50;
const SIG_Z64_LOC = 0x07064b50, SIG_Z64_EOCD = 0x06064b50;

const ler = async (blob, ini, fim) => new DataView(await blob.slice(ini, fim).arrayBuffer());
const u64 = (dv, p) => Number(dv.getBigUint64(p, true));

export async function lerZip(blob) {
  const tam = blob.size;
  const janela = Math.min(tam, 65557);
  const fim = await ler(blob, tam - janela, tam);
  let eocd = -1;
  for (let i = janela - 22; i >= 0; i--) if (fim.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  if (eocd < 0) throw new Error("O arquivo não é um ZIP/CBZ válido.");

  let total = fim.getUint16(eocd + 10, true);
  let cdTam = fim.getUint32(eocd + 12, true);
  let cdOff = fim.getUint32(eocd + 16, true);

  // ZIP64 (arquivos muito grandes)
  if (cdOff === 0xffffffff || cdTam === 0xffffffff || total === 0xffff) {
    const locPos = eocd - 20;
    if (locPos >= 0 && fim.getUint32(locPos, true) === SIG_Z64_LOC) {
      const z64Off = u64(fim, locPos + 8);
      const z = await ler(blob, z64Off, z64Off + 56);
      if (z.getUint32(0, true) === SIG_Z64_EOCD) {
        total = u64(z, 32); cdTam = u64(z, 40); cdOff = u64(z, 48);
      }
    }
  }

  const cd = await ler(blob, cdOff, cdOff + cdTam);
  const utf8 = new TextDecoder("utf-8");
  const entradas = [];
  let p = 0;
  for (let n = 0; n < total && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== SIG_CD) break;
    const flags = cd.getUint16(p + 8, true);
    const metodo = cd.getUint16(p + 10, true);
    let comp = cd.getUint32(p + 20, true);
    let orig = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    let off = cd.getUint32(p + 42, true);
    const nome = utf8.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    if (orig === 0xffffffff || comp === 0xffffffff || off === 0xffffffff) {
      let q = p + 46 + nl;
      const fimExtra = q + xl;
      while (q + 4 <= fimExtra) {
        const id = cd.getUint16(q, true), sz = cd.getUint16(q + 2, true);
        if (id === 0x0001) {
          let r = q + 4;
          if (orig === 0xffffffff) { orig = u64(cd, r); r += 8; }
          if (comp === 0xffffffff) { comp = u64(cd, r); r += 8; }
          if (off === 0xffffffff) { off = u64(cd, r); }
          break;
        }
        q += 4 + sz;
      }
    }
    entradas.push({
      nome, metodo, comp, orig, off,
      pasta: nome.endsWith("/"),
      cifrado: !!(flags & 1),
      blob: () => extrair(blob, { nome, metodo, comp, off, cifrado: !!(flags & 1) }),
    });
    p += 46 + nl + xl + cl;
  }
  return entradas;
}

async function extrair(blob, e) {
  if (e.cifrado) throw new Error(`"${e.nome}" está protegido por senha.`);
  const h = await ler(blob, e.off, e.off + 30);
  if (h.getUint32(0, true) !== SIG_LOCAL) throw new Error(`Entrada corrompida: ${e.nome}`);
  const ini = e.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  const dados = blob.slice(ini, ini + e.comp);
  if (e.metodo === 0) return dados;
  if (e.metodo === 8) {
    if (typeof DecompressionStream === "undefined") throw new Error("Seu navegador é antigo demais para abrir ZIP. Atualize o Chrome/Firefox.");
    return new Response(dados.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
  }
  throw new Error(`Compressão não suportada (${e.metodo}) em ${e.nome}`);
}
