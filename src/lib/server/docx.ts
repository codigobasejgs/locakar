import "server-only";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const MAX_XML = 20 * 1024 * 1024; // limite de saída evita "zip bomb"

interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  size: number;
  flags: number;
  time: number;
  date: number;
  /** Bytes comprimidos, como estão no arquivo. */
  data: Buffer;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/**
 * Lê as entradas do ZIP pelo diretório central.
 * ponytail: sem ZIP64 (DOCX > 4 GB); usar biblioteca de ZIP se precisar.
 */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Arquivo DOCX inválido.");

  const entries: ZipEntry[] = [];
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0 && p + 46 <= buf.length; n--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    entries.push({
      name: buf.toString("utf8", p + 46, p + 46 + nameLen),
      flags: buf.readUInt16LE(p + 8) & 0x800, // só UTF-8; tamanhos vão no cabeçalho local (sem data descriptor)
      method: buf.readUInt16LE(p + 10),
      time: buf.readUInt16LE(p + 12),
      date: buf.readUInt16LE(p + 14),
      crc: buf.readUInt32LE(p + 16),
      size: buf.readUInt32LE(p + 24),
      data: buf.subarray(start, start + buf.readUInt32LE(p + 20)),
    });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return entries;
}

const inflate = (e: ZipEntry) => {
  if (e.method === 0) return e.data;
  if (e.method === 8) return inflateRawSync(e.data, { maxOutputLength: MAX_XML });
  throw new Error("Arquivo DOCX com compressão não suportada.");
};

export function zipEntry(name: string, raw: Buffer, base?: Pick<ZipEntry, "flags" | "time" | "date">): ZipEntry {
  return { name, method: 8, crc: crc32(raw), size: raw.length, data: deflateRawSync(raw), flags: base?.flags ?? 0x800, time: base?.time ?? 0, date: base?.date ?? 0x21 };
}

export function writeZip(entries: ZipEntry[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(e.flags, 6);
    h.writeUInt16LE(e.method, 8);
    h.writeUInt16LE(e.time, 10);
    h.writeUInt16LE(e.date, 12);
    h.writeUInt32LE(e.crc >>> 0, 14);
    h.writeUInt32LE(e.data.length, 18);
    h.writeUInt32LE(e.size, 22);
    h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(e.flags, 8);
    c.writeUInt16LE(e.method, 10);
    c.writeUInt16LE(e.time, 12);
    c.writeUInt16LE(e.date, 14);
    c.writeUInt32LE(e.crc >>> 0, 16);
    c.writeUInt32LE(e.data.length, 20);
    c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    parts.push(h, name, e.data);
    central.push(c, name);
    offset += 30 + name.length + e.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

const decode = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m),
  );
const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Extrai o texto de um DOCX (`word/document.xml`).
 * Gemini não lê DOCX como documento, então a análise recebe o texto puro.
 * ponytail: ignora cabeçalhos/rodapés.
 */
export function docxText(bytes: Uint8Array): string {
  const entry = readZip(bytes).find((e) => e.name === "word/document.xml");
  if (!entry) throw new Error("Arquivo DOCX sem conteúdo de documento.");
  return decode(
    inflate(entry)
      .toString("utf8")
      .replace(/<\/w:p>|<w:br\/>/g, "\n")
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// <w:t> com texto (não casa <w:tab/>, <w:tbl>, <w:t/>) e parágrafo <w:p> (não casa <w:p/>, <w:pPr>, <w:proofErr>).
// ponytail: parágrafo dentro de caixa de texto (w:txbxContent) corta o parágrafo externo; trecho que cruza parágrafos não é achado.
const TEXT = /<w:t(\s[^>]*)?>([^<]*)<\/w:t>/g;
const PARAGRAPH = /<w:p(?:\s[^>]*?)?(?<!\/)>[\s\S]*?<\/w:p>/g;

/**
 * Trecho como regex: espaço casa qualquer sequência de espaços/tabs (o texto da IA vem de docxText);
 * trecho que começa/termina em letra ou número só casa palavra inteira ("SP" não casa em "DISPOSIÇÕES").
 */
const pattern = (search: string) => {
  const s = search.trim();
  const body = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s\\u00a0]+");
  return `${/^[\p{L}\p{N}]/u.test(s) ? "(?<![\\p{L}\\p{N}])" : ""}${body}${/[\p{L}\p{N}]$/u.test(s) ? "(?![\\p{L}\\p{N}])" : ""}`;
};
/** Lacuna ("____", "{{X}}", "[..]", "....") se repete com sentidos diferentes (KM de saída e de devolução): só a 1ª ocorrência. */
const isBlank = (search: string) => /_{3,}|\{\{[^}]*\}\}|\[[^\]]*\]|\.{4,}/.test(search);

/** Troca [start, end) do texto do parágrafo por `value`, mantendo a formatação do run onde o trecho começa. */
function replaceRange(texts: string[], start: number, end: number, value: string) {
  let pos = 0;
  let placed = false;
  for (let i = 0; i < texts.length; i++) {
    const a = pos;
    const b = pos + texts[i].length;
    pos = b;
    if (a >= end) break;
    if (b <= start) continue;
    texts[i] = texts[i].slice(0, Math.max(start, a) - a) + (placed ? "" : value) + texts[i].slice(Math.min(end, b) - a);
    placed = true;
  }
}

function fillXml(xml: string, pairs: [string, string][], found: Set<string>) {
  // Uma regex com todos os trechos (mais longos primeiro) e uma passada só: valor já trocado nunca é trocado de novo.
  const re = new RegExp(pairs.map(([s]) => `(${pattern(s)})`).join("|"), "gu");
  return xml.replace(PARAGRAPH, (para) => {
    const texts = [...para.matchAll(TEXT)].map((m) => decode(m[2]));
    if (!texts.length) return para;
    // O Word quebra o texto em vários runs: busca no texto do parágrafo inteiro.
    const hits: { start: number; end: number; value: string }[] = [];
    for (const m of texts.join("").matchAll(re)) {
      const [search, value] = pairs[m.slice(1).findIndex((g) => g !== undefined)];
      if (isBlank(search) && found.has(search)) continue;
      found.add(search);
      hits.push({ start: m.index, end: m.index + m[0].length, value });
    }
    if (!hits.length) return para;
    // Do fim para o começo: as posições anteriores continuam válidas.
    for (const h of hits.reverse()) replaceRange(texts, h.start, h.end, h.value);
    let i = 0;
    return para.replace(TEXT, (_m, attrs = "") => `<w:t${/xml:space=/.test(attrs) ? attrs : `${attrs} xml:space="preserve"`}>${encode(texts[i++])}</w:t>`);
  });
}

/**
 * Preenche o DOCX original da locadora trocando cada trecho mapeado pelo valor resolvido.
 * Layout, fontes e cláusulas ficam intactos; só o texto dos campos muda. Corpo, cabeçalhos e rodapés.
 */
export function fillDocx(bytes: Uint8Array, snapshot: Record<string, string>): { bytes: Uint8Array; unmatched: string[] } {
  // Trechos mais longos primeiro: "________________" não é consumido por "________".
  const pairs = Object.entries(snapshot)
    .filter(([s, v]) => s.trim() && s !== v)
    .sort((a, b) => b[0].length - a[0].length);
  const found = new Set<string>();
  if (!pairs.length) return { bytes, unmatched: [] };
  const entries = readZip(bytes).map((e) => {
    if (!/^word\/(document|header\d*|footer\d*)\.xml$/.test(e.name)) return e;
    const xml = inflate(e).toString("utf8");
    const next = fillXml(xml, pairs, found);
    return next === xml ? e : zipEntry(e.name, Buffer.from(next, "utf8"), e);
  });
  if (!entries.some((e) => e.name === "word/document.xml")) throw new Error("Arquivo DOCX sem conteúdo de documento.");
  return { bytes: writeZip(entries), unmatched: pairs.map(([s]) => s).filter((s) => !found.has(s)) };
}
