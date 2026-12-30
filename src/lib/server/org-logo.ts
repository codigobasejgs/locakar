import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { docIssuer } from "@/lib/documents";
import type { PdfCompany } from "@/lib/pdf";
import { SUPABASE_URL } from "@/lib/supabase/env";
import { brand, currentOrg } from "./org-context";

/** Logo do Storage público da plataforma ou de /logos|/brand do próprio site (nunca URL arbitrária: evita SSRF). */
export async function fetchLogo(url: string | undefined) {
  const base = SUPABASE_URL.replace(/\/+$/, "");
  if (url && /^\/(logos|brand)\/[\w./-]+\.(png|jpe?g|webp)$/i.test(url) && !url.includes("..")) {
    return readFile(path.join(process.cwd(), "public", url)).catch(() => null);
  }
  if (!url || !base || !url.startsWith(`${base}/storage/v1/object/public/`)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const buf = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    return buf && buf.length <= 5 * 1024 * 1024 ? buf : null;
  } catch {
    return null;
  }
}

/** Quem emite o PDF: nome, cor e logo da locadora da requisição. Sem logo, o cabeçalho leva o nome em texto. */
export async function pdfIssuer(): Promise<PdfCompany> {
  const b = brand(), org = currentOrg()?.org, own = org?.branding?.logo ?? (org?.slug === "locakar" ? "/logos/locakar-logo-light.png" : undefined);
  const raw = (await fetchLogo(own)) ?? (await fetchLogo(org?.branding?.logoCompact));
  // Conversão para PNG: o pdf-lib não lê WebP e um logo grande pesaria em cada contrato.
  const logo = raw ? await sharp(raw).resize(448, 224, { fit: "inside", withoutEnlargement: true }).png().toBuffer().then((x) => new Uint8Array(x), () => null) : null;
  const { contact } = docIssuer(org);
  return { name: b.name, legalName: b.legalName, primary: b.primary, contact, logo };
}
