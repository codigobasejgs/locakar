/**
 * Documentos imprimíveis (HTML autocontido): contrato assinado e termos de vistoria.
 * Uso interno do painel (impressão). Para o cliente (e-mail/WhatsApp) os documentos saem em PDF: ver lib/pdf.ts.
 */
import type { CompanyProfile, Contract, Inspection, Organization } from "@/types";
import { FUEL_LABEL } from "./contract";
import { formatCurrency, formatDate, formatNumber, maskPhone } from "./utils";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");
const img = (src?: string) => (src?.startsWith("data:image/png;base64,") ? `<img src="${src}" alt="assinatura" style="height:70px;max-width:260px">` : "");

/** Locadora dona do documento: nome e contato dela no cabeçalho, nunca os de outra. */
export interface DocIssuer { name: string; contact: string }
export const docIssuer = (org: Organization | null | undefined): DocIssuer => ({
  name: org?.branding?.displayName || org?.name || "Locadora",
  contact: [org?.website?.replace(/^https?:\/\//, ""), (org?.whatsapp || org?.phone) && `WhatsApp ${maskPhone((org.whatsapp || org.phone)!.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, ""))}`].filter(Boolean).join(" · "),
});

function page(title: string, body: string, by: DocIssuer) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;color:#18181b;max-width:760px;margin:24px auto;padding:0 20px;line-height:1.5}
h1{font-size:20px;margin:0 0 4px}pre{white-space:pre-wrap;font-family:inherit;font-size:13px}
.box{border:1px solid #d4d4d8;border-radius:10px;padding:14px 16px;margin:14px 0}.muted{color:#71717a;font-size:12px}
.sig{display:flex;gap:24px;flex-wrap:wrap}.sig>div{flex:1;min-width:240px;border-top:1px solid #18181b;padding-top:6px;margin-top:40px}
table{width:100%;border-collapse:collapse;font-size:13px}td{padding:5px 0;border-bottom:1px solid #f4f4f5}
@media print{body{margin:0}}</style></head><body>
<p class="muted">${esc(by.name)}${by.contact ? ` · ${esc(by.contact)}` : ""}</p>${body}</body></html>`;
}

/** `withSelfie`: só para uso interno da equipe (impressão pelo painel). E-mails nunca levam a foto. */
export function contractDocument(c: Contract, by: DocIssuer, { withSelfie = false }: { withSelfie?: boolean } = {}) {
  const signed = c.status === "signed";
  const selfie = c.selfie?.startsWith("data:image/jpeg;base64,") ? c.selfie : undefined;
  return page(
    `Contrato de locação — ${by.name}`,
    `<pre>${esc(c.content)}</pre>
<div class="sig">
  <div>${img(c.companySignature)}<br><strong>${esc(c.companySigner ?? "LOCADORA")}</strong><br><span class="muted">LOCADORA · emitido em ${when(c.issuedAt)}</span></div>
  <div>${signed ? img(c.signature) : ""}<br><strong>${esc(c.signedName ?? c.clientName)}</strong><br><span class="muted">LOCATÁRIO · ${signed ? `assinado em ${when(c.signedAt)}` : "aguardando assinatura"}</span></div>
</div>
<div class="box muted">
  <strong>Registro de assinatura eletrônica</strong><br>
  Situação: ${signed ? "ASSINADO" : c.status === "cancelled" ? "CANCELADO" : "AGUARDANDO ASSINATURA"}<br>
  ${signed ? `Assinado por ${esc(c.signedName ?? "")} (CPF ${esc(c.signedCpf ?? "")}) em ${when(c.signedAt)} · IP ${esc(c.signedIp ?? "—")}<br>` : ""}
  ${signed ? `Identidade confirmada por CPF e selfie capturada ao vivo no ato da assinatura${withSelfie && selfie ? "" : " (arquivada com a ${esc(by.name)})"}.<br>` : ""}
  ${withSelfie && selfie ? `<img src="${selfie}" alt="selfie do assinante" style="height:120px;border-radius:8px;margin:6px 0"><br>` : ""}
  Código de integridade do conteúdo (SHA-256): ${esc(c.contentHash ?? "—")}
</div>`,
    by,
  );
}

export function inspectionDocument(kind: "delivery" | "return", i: Inspection, meta: { clientName: string; vehicle: string; plate: string }, by: DocIssuer) {
  const title = kind === "delivery" ? "Termo de entrega do veículo (check-out)" : "Termo de devolução do veículo (check-in)";
  const items = i.items
    .map((it) => `<tr><td>${esc(it.label)}</td><td style="text-align:right">${it.ok ? "OK" : "COM AVARIA"}${it.note ? ` — ${esc(it.note)}` : ""}</td></tr>`)
    .join("");
  return page(
    `${title} — ${by.name}`,
    `<h1>${esc(title)}</h1>
<table>
<tr><td>Locatário</td><td style="text-align:right">${esc(meta.clientName)}</td></tr>
<tr><td>Veículo</td><td style="text-align:right">${esc(meta.vehicle)} · ${esc(meta.plate)}</td></tr>
<tr><td>Data e hora</td><td style="text-align:right">${when(i.at)}</td></tr>
<tr><td>Quilometragem</td><td style="text-align:right">${formatNumber(i.km)} km</td></tr>
<tr><td>Combustível</td><td style="text-align:right">${FUEL_LABEL[i.fuel]}</td></tr>
${i.extraCharges ? `<tr><td>Valores adicionais</td><td style="text-align:right">${formatCurrency(i.extraCharges)}</td></tr>` : ""}
</table>
<h2 style="font-size:15px;margin-top:18px">Checklist</h2><table>${items}</table>
${i.damages ? `<div class="box"><strong>Avarias registradas</strong><br>${esc(i.damages)}</div>` : ""}
${i.notes ? `<div class="box"><strong>Observações</strong><br>${esc(i.notes)}</div>` : ""}
<div class="sig">
  <div><br><strong>${esc(i.staffName)}</strong><br><span class="muted">Responsável pela ${esc(by.name)}</span></div>
  <div>${img(i.clientSignature)}<br><strong>${esc(i.clientName)}</strong><br><span class="muted">Locatário · assinado em ${when(i.at)}</span></div>
</div>`,
    by,
  );
}

export function paymentReceiptDocument(params: {
  company: CompanyProfile;
  issuer: DocIssuer;
  receiptNumber: string;
  clientName: string;
  clientDoc: string;
  vehicleName: string;
  vehiclePlate: string;
  rentalId: string;
  description: string;
  amount: number;
  paymentDate: string;
  paymentMethod: string;
  notes?: string;
  issuedAt?: string;
}) {
  const { company, issuer: by, receiptNumber, clientName, clientDoc, vehicleName, vehiclePlate, rentalId, description, amount, paymentDate, paymentMethod, notes, issuedAt } = params;
  return page(
    `Recibo de Pagamento — ${by.name} #${receiptNumber}`,
    `<h1>RECIBO DE PAGAMENTO</h1>
<p class="muted">Nº ${esc(receiptNumber)} · Emitido em ${when(issuedAt || new Date().toISOString())}</p>
<div class="box">
  <strong style="font-size:18px;color:#18181b">${formatCurrency(amount)}</strong>
  <p style="margin:4px 0 0;font-size:13px">Recebemos de <strong>${esc(clientName)}</strong> (Doc: ${esc(clientDoc)}) a importância supra referente a:</p>
  <p style="margin:6px 0;font-weight:600">${esc(description)}</p>
</div>
<table>
  <tr><td>Veículo</td><td style="text-align:right"><strong>${esc(vehicleName)}</strong> · Placa ${esc(vehiclePlate)}</td></tr>
  <tr><td>Contrato / Locação</td><td style="text-align:right">#${esc(rentalId.slice(0, 8).toUpperCase())}</td></tr>
  <tr><td>Data do pagamento</td><td style="text-align:right">${formatDate(paymentDate)}</td></tr>
  <tr><td>Forma de pagamento</td><td style="text-align:right">${esc(paymentMethod)}</td></tr>
  ${notes ? `<tr><td>Observações</td><td style="text-align:right">${esc(notes)}</td></tr>` : ""}
</table>
<div class="sig">
  <div>
    ${company.signerSignature ? img(company.signerSignature) : ""}<br>
    <strong>${esc(company.signerName || company.legalName || by.name)}</strong><br>
    <span class="muted">${esc(company.legalName || by.name)} · CNPJ ${esc(company.cnpj || "—")}<br>${esc(company.address || "")}</span>
  </div>
  <div>
    <br>
    <strong>${esc(clientName)}</strong><br>
    <span class="muted">Locatário / Pagador</span>
  </div>
</div>`,
    by,
  );
}
