/**
 * Leitura de planilhas no aparelho (CSV e XLSX), sem enviar o arquivo e sem executar nada:
 * de célula com fórmula só se lê o último valor salvo. Puro: roda no navegador e no Node (testes).
 */
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 20_000;

/** CSV com vírgula, ponto e vírgula ou tabulação (detectado na 1ª linha), aspas e quebra de linha dentro da célula. */
export function parseCSV(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => first.split(c).length - 1;
  const sep = [";", "\t", ","].sort((a, b) => count(b) - count(a))[0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const endCell = () => { row.push(cell.trim()); cell = ""; };
  const endRow = () => { endCell(); if (row.some((c) => c !== "")) rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.trim() === "") { cell = ""; quoted = true; }
    else if (ch === sep) endCell();
    else if (ch === "\n") endRow();
    else if (ch !== "\r") cell += ch;
    if (rows.length > MAX_ROWS) throw new Error("A planilha tem linhas demais. Divida em arquivos menores.");
  }
  if (cell || row.length) endRow();
  return rows;
}

async function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("O arquivo não é uma planilha XLSX válida.");
  const out = new Map<string, string>(), dec = new TextDecoder();
  let p = view.getUint32(eocd + 16, true), total = 0;
  for (let n = view.getUint16(eocd + 10, true); n > 0 && p + 46 <= bytes.length; n--) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true), size = view.getUint32(p + 20, true), raw = view.getUint32(p + 24, true), len = view.getUint16(p + 28, true), local = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + len));
    if (wanted(name)) {
      total += raw;
      if (total > 80 * 1024 * 1024) throw new Error("A planilha é grande demais para ler no aparelho.");
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.slice(start, start + size);
      out.set(name, method === 0 ? dec.decode(data) : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text());
    }
    p += 46 + len + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  return out;
}

const unescape = (s: string) => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[e.toLowerCase()]!));
const texts = (xml: string) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unescape(m[1])).join("");
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const column = (ref: string) => [...ref.replace(/\d+/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
/** Número de série do Excel → AAAA-MM-DD (com hora, quando houver). */
export function excelDate(serial: number) {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86_400_000));
  const iso = d.toISOString();
  return serial % 1 ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
}

/** Primeira aba do XLSX como texto. */
export async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  const files = await unzip(bytes, (n) => /^xl\/(sharedStrings|styles|workbook)\.xml$|^xl\/_rels\/workbook\.xml\.rels$|^xl\/worksheets\/[^/]+\.xml$/.test(n));
  const rels = files.get("xl/_rels/workbook.xml.rels") ?? "";
  const id = attr((files.get("xl/workbook.xml") ?? "").match(/<(?:\w+:)?sheet\s[^>]*>/)?.[0] ?? "", "r:id");
  const target = [...rels.matchAll(/<Relationship\s[^>]*>/g)].map((m) => m[0]).find((t) => attr(t, "Id") === id);
  const path = target ? `xl/${attr(target, "Target")!.replace(/^\/?(xl\/)?/, "")}` : [...files.keys()].filter((k) => k.startsWith("xl/worksheets/")).sort()[0];
  const sheet = files.get(path ?? "");
  if (!sheet) throw new Error("Nenhuma aba encontrada na planilha.");
  const shared = [...(files.get("xl/sharedStrings.xml") ?? "").matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1]));
  const styles = files.get("xl/styles.xml") ?? "";
  const custom = new Map([...styles.matchAll(/<(?:\w+:)?numFmt\s[^>]*>/g)].map((m) => [Number(attr(m[0], "numFmtId")), attr(m[0], "formatCode") ?? ""]));
  const xfs = [...(styles.match(/<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/)?.[0] ?? "").matchAll(/<(?:\w+:)?xf\s[^>]*>/g)].map((m) => Number(attr(m[0], "numFmtId") ?? 0));
  const isDate = (style: number) => { const f = xfs[style] ?? 0; return (f >= 14 && f <= 22) || (f >= 45 && f <= 47) || /[dmy]/i.test((custom.get(f) ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, "")); };
  const rows: string[][] = [];
  for (const r of sheet.matchAll(/<(?:\w+:)?row[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const row: string[] = [];
    let next = 0;
    for (const c of (r[1] ?? "").matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const tag = c[1] ?? "", ref = attr(tag, "r"), at = ref ? column(ref) : next, type = attr(tag, "t"), v = c[2]?.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = texts(c[2] ?? "");
      else if (type === "b") value = v === "1" ? "Sim" : "Não";
      else if (type === "e") value = "";
      else if (v != null) value = type !== "str" && isDate(Number(attr(tag, "s") ?? 0)) && Number.isFinite(Number(v)) ? excelDate(Number(v)) : unescape(v);
      while (row.length < at) row.push("");
      row[at] = value.trim();
      next = at + 1;
    }
    if (row.some(Boolean)) rows.push(Array.from(row, (x) => x ?? ""));
    if (rows.length > MAX_ROWS) throw new Error("A planilha tem linhas demais. Divida em arquivos menores.");
  }
  return rows;
}

export async function readSheet(name: string, bytes: Uint8Array): Promise<string[][]> {
  if (bytes.length > MAX_BYTES) throw new Error("O arquivo passa de 10 MB.");
  if (/\.xlsx$/i.test(name)) return readXlsx(bytes);
  if (/\.xls$/i.test(name)) throw new Error("Formato XLS antigo: salve como XLSX ou CSV.");
  // Excel brasileiro costuma salvar CSV em Windows-1252.
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("windows-1252").decode(bytes); }
  return parseCSV(text);
}
