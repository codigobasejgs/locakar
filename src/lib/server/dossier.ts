import "server-only";
import { createHash } from "node:crypto";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { csvCell } from "@/lib/analytics";
import { writeZip, zipEntry } from "@/lib/server/docx";
import { formatCurrency } from "@/lib/utils";

/** Item 19: PDF de leitura e pacote dos originais. Os arquivos entram byte a byte e são conferidos pelo resumo digital. */
export interface CaseEvent { at: string | null; type: string; id: string; title: string; detail?: string | null; cents?: number | null; status?: string | null; hash?: string | null }
export interface CaseFile { id: string; name: string; bucket: string; path: string; sha256: string; size: number; mime: string | null; addedAt: string }
export interface Manifest { case: { id: string; number: number; title: string; kind: string; status: string; summary: string | null }; timeline: { events: CaseEvent[]; gaps: { type: string; id: string; message: string }[] }; files: CaseFile[] }

const KIND: Record<string, string> = { file: "documento", note: "nota", possession: "uso do veículo", rental: "locação", receipt: "parcela", contract: "contrato", fine: "multa", inspection: "vistoria", finding: "apontamento", dispute: "contestação", incident: "ocorrência", external_signature: "assinatura externa" };
export const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const day = (iso: string | null) => (iso ? (/T|\s/.test(iso) ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : iso.split("-").reverse().join("/")) : "sem data");
const clean = (s: string) => s.replace(/[^\n\x20-\x7E\xA0-\xFF–—‘’“”•…]/g, "");

export async function dossierPdf(m: Manifest, org: string, generatedAt: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), r = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold), W = 595.28, H = 841.89, M = 48;
  doc.setTitle(`Caso ${m.case.number} - ${m.case.title}`); doc.setLanguage("pt-BR"); doc.setCreator(org); doc.setProducer(org);
  let page = doc.addPage([W, H]), y = H - M;
  const wrap = (t: string, f: PDFFont, size: number, max: number) => clean(t).split("\n").flatMap((l) => {
    const out: string[] = []; let line = "";
    for (let w of l.split(" ")) {
      while (f.widthOfTextAtSize(w, size) > max) { let n = w.length; while (n > 1 && f.widthOfTextAtSize(w.slice(0, n), size) > max) n--; if (line) { out.push(line); line = ""; } out.push(w.slice(0, n)); w = w.slice(n); }
      const next = line ? `${line} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) > max) { out.push(line); line = w; } else line = next;
    }
    return [...out, line];
  });
  const text = (t: string, o: { f?: PDFFont; size?: number; x?: number; gap?: number; tone?: number } = {}) => {
    const f = o.f ?? r, size = o.size ?? 10, x = o.x ?? M;
    for (const l of wrap(t, f, size, W - M - x)) { if (y < 70) { page = doc.addPage([W, H]); y = H - M; } page.drawText(l, { x, y, size, font: f, color: rgb(o.tone ?? 0.1, o.tone ?? 0.1, o.tone ?? 0.12) }); y -= size * 1.45; }
    y -= o.gap ?? 0;
  };
  const title = (t: string) => { if (y < 130) { page = doc.addPage([W, H]); y = H - M; } y -= 8; text(t, { f: b, size: 13, gap: 4 }); };
  text(org, { size: 9, tone: 0.45, gap: 12 }); text(`Caso ${m.case.number}: ${m.case.title}`, { f: b, size: 18, gap: 4 }); text(`Gerado em ${day(generatedAt)}. Cópia de leitura: os originais estão no pacote, com o resumo digital de cada arquivo.`, { size: 9, tone: 0.45, gap: 8 });
  if (m.case.summary) { title("Resumo"); text(m.case.summary); }
  title("Linha do tempo");
  if (!m.timeline.events.length) text("Nenhum fato vinculado ao caso.");
  for (const e of m.timeline.events) { if (y < 120) { page = doc.addPage([W, H]); y = H - M; } text(`${day(e.at)}  ${e.title}${e.cents ? `  ${formatCurrency(e.cents / 100)}` : ""}`, { f: b }); if (e.detail) text(e.detail, { x: M + 12 }); text(`Origem: ${KIND[e.type] ?? e.type} ${e.id}${e.hash ? ` · resumo ${e.hash.slice(0, 16)}` : ""}`, { x: M + 12, size: 8, tone: 0.5, gap: 5 }); }
  title("Lacunas"); if (!m.timeline.gaps.length) text("Nenhuma lacuna identificada pelos vínculos do caso."); for (const g of m.timeline.gaps) text(`• ${g.message} (${KIND[g.type] ?? g.type} ${g.id})`);
  title("Documentos do pacote"); if (!m.files.length) text("Nenhum documento compartilhável."); for (const f of m.files) { text(f.name, { f: b }); text(`${f.size} bytes · anexado em ${day(f.addedAt)}\nSHA-256 ${f.sha256}`, { x: M + 12, size: 8, tone: 0.4, gap: 4 }); }
  const pages = doc.getPages(); pages.forEach((p, i) => p.drawText(clean(`Caso ${m.case.number} · página ${i + 1} de ${pages.length}`), { x: M, y: 34, size: 8, font: r, color: rgb(0.5, 0.5, 0.5) }));
  return doc.save();
}

/** `read` devolve os bytes do arquivo ou null. Arquivo ausente ou alterado fica fora do pacote e é apontado no índice. */
export async function dossierZip(m: Manifest, read: (f: CaseFile) => Promise<Uint8Array | null>, generatedAt: string): Promise<{ zip: Uint8Array; index: { file: string; sha256: string; situation: string }[] }> {
  const entries = [], index: { file: string; sha256: string; situation: string; id: string; size: number }[] = [], used = new Set<string>();
  for (const [i, f] of m.files.entries()) {
    const base = f.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(-120) || "arquivo", name = `originais/${String(i + 1).padStart(3, "0")}-${base}`;
    const bytes = await read(f).catch(() => null), situation = !bytes ? "ausente no armazenamento" : sha256(bytes) !== f.sha256 ? "conteúdo diferente do anexado" : "íntegro";
    if (bytes && situation === "íntegro" && !used.has(name)) { used.add(name); entries.push(zipEntry(name, Buffer.from(bytes))); }
    index.push({ id: f.id, file: name, sha256: f.sha256, size: f.size, situation });
  }
  const csv = `﻿${[["Arquivo", "Identificador", "Tamanho", "SHA-256", "Situação"], ...index.map((x) => [x.file, x.id, x.size, x.sha256, x.situation])].map((l) => l.map(csvCell).join(";")).join("\r\n")}\r\n`;
  entries.push(zipEntry("indice.csv", Buffer.from(csv)), zipEntry("linha-do-tempo.json", Buffer.from(JSON.stringify({ geradoEm: generatedAt, caso: m.case, ...m.timeline }, null, 2))));
  return { zip: writeZip(entries), index };
}

/** Imprime o código e a versão em todas as páginas, antes de o titular assinar. */
export async function stampPdf(bytes: Uint8Array, code: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes), f = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of doc.getPages()) p.drawText(`Documento ${code}`, { x: 24, y: 14, size: 8, font: f, color: rgb(0.35, 0.35, 0.35) });
  doc.setSubject(code);
  return doc.save();
}
