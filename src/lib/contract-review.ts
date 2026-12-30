/** Itens 20 e 21: comparação de versões, pendências que impedem emitir e código do documento externo. Puro. */
import { cents } from "./finance";
import { formatCurrency, normalizeDoc } from "./utils";
import type { Client, Rental } from "@/types";

export interface DiffPart { type: "same" | "add" | "del"; text: string }
/** Diferença por palavra (LCS). Textos muito longos comparam por linha para não travar o aparelho. */
export function diffText(before: string, after: string): DiffPart[] {
  const words = (s: string): string[] => s.match(/\s+|[^\s]+/g) ?? [], lines = (s: string): string[] => s.split(/(?<=\n)/);
  let a = words(before), b = words(after);
  if (a.length * b.length > 4_000_000) { a = lines(before); b = lines(after); }
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e), w = y.length + 1, t = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out: DiffPart[] = [], push = (type: DiffPart["type"], text: string) => { if (!text) return; const l = out.at(-1); if (l?.type === type) l.text += text; else out.push({ type, text }); };
  push("same", a.slice(0, s).join(""));
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { push("same", x[i]); i++; j++; }
    else if (j >= y.length || (i < x.length && t[(i + 1) * w + j] >= t[i * w + j + 1])) push("del", x[i++]);
    else push("add", y[j++]);
  }
  push("same", a.slice(a.length - e).join(""));
  return out;
}

/** Campos ainda não preenchidos: {{campo}}, [campo], ____ e "undefined". Linha de assinatura não é campo vazio. */
export function pendingPlaceholders(text: string): string[] {
  const body = text.split("\n").filter((l) => !(/_{5,}/.test(l) && (!/[^\s_.:/-]/.test(l) || /assinatura|locador|locat[aá]ri|testemunha|contratad|contratante/i.test(l)))).join("\n");
  return [...new Set([...body.matchAll(/\{\{\s*([^}]{1,60})\s*\}\}|\[(?=[A-ZÀ-Ú])([A-ZÀ-Ú0-9 /_.-]{3,60})\]|_{5,}|\b(?:undefined|null|NaN|Invalid Date)\b/g)].map((m) => (m[1] ?? m[2] ?? m[0]).trim()))];
}
const reais = (text: string) => [...text.matchAll(/R\$\s*([\d.]+(?:,\d{2})?)/g)].map((m) => cents(Number(m[1].replace(/\./g, "").replace(",", "."))));

export interface ContractIssue { code: string; blocking: boolean; text: string; fix: string }
/** Compara contrato × locação × proposta aceita. Item bloqueante impede a emissão até a correção. */
export function contractIssues(content: string, rental: Pick<Rental, "startDate" | "endDate" | "deposit" | "weeklyRate" | "billing">, client: Pick<Client, "name" | "cpf" | "email" | "phone"> | undefined, proposal?: { totalCents?: number; dailyCents?: number; name?: string } | null, signers = 2): ContractIssue[] {
  const out: ContractIssue[] = [], values = reais(content), price = cents(rental.billing?.amount ?? rental.weeklyRate);
  const add = (code: string, blocking: boolean, text: string, fix: string) => out.push({ code, blocking, text, fix });
  const holes = pendingPlaceholders(content);
  if (holes.length) add("placeholder", true, `Campos sem preencher: ${holes.slice(0, 6).join(", ")}.`, "Complete o cadastro ou o valor manual e gere de novo.");
  if (price > 0 && !values.includes(price)) add("price", true, `O valor da parcela (${formatCurrency(price / 100)}) não aparece no contrato.`, "Confira o valor na locação e gere o contrato de novo.");
  if (rental.deposit && !values.includes(cents(rental.deposit))) add("deposit", true, `A caução (${formatCurrency(rental.deposit)}) não aparece no contrato.`, "Confira a caução na locação ou no modelo.");
  if (client && !normalizeDoc(content).includes(normalizeDoc(client.cpf))) add("document", true, "O CPF ou CNPJ do locatário não aparece no contrato.", "Corrija o documento no cadastro do cliente e gere de novo.");
  if (proposal?.totalCents && !values.includes(proposal.totalCents) && !(proposal.dailyCents && values.includes(proposal.dailyCents))) add("proposal", true, `O valor aceito na proposta (${formatCurrency(proposal.totalCents / 100)}) não aparece no contrato.`, "Ajuste a locação ao que o cliente aceitou, ou faça nova proposta.");
  if (client && !client.email && !client.phone) add("signer", true, "O locatário está sem e-mail e telefone para assinar.", "Complete o contato no cadastro.");
  const [y, m, d] = rental.startDate.split("-");
  if (!content.includes(`${d}/${m}/${y}`)) add("start", false, `A data de início (${d}/${m}/${y}) não foi encontrada no texto.`, "Confira se o modelo mostra a data por extenso.");
  if (signers < 2) add("signers", false, "O modelo prevê só uma assinatura.", "Confira quem precisa assinar.");
  return out;
}

/** Código impresso no PDF e conferido na volta: FE-<contrato>-V<versão>-<dígitos do conteúdo>. */
export const documentCode = (contractId: string, version: number, contentHash: string) => `FE-${contractId.replace(/[^0-9a-z]/gi, "").slice(0, 8).toUpperCase()}-V${version}-${contentHash.slice(0, 6).toUpperCase()}`;

/** Lê os campos de um auto de infração já convertido em texto no aparelho. São candidatos: a pessoa confere. */
export function readFineText(text: string) {
  const t = text.replace(/\s+/g, " "), pick = (re: RegExp) => t.match(re)?.[1]?.trim(), iso = (d?: string) => d?.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");
  return {
    plate: pick(/\b([A-Z]{3}-?\d[A-Z0-9]\d{2})\b/i)?.replace("-", "").toUpperCase(),
    noticeNumber: pick(/(?:auto(?:\s+de\s+infra\S+)?|AIT)(?:\s*n[º°o.]*)?\W{0,10}((?=[A-Z0-9-]*\d{3})[A-Z0-9][A-Z0-9-]{6,15})/i),
    date: iso(pick(/(?:data(?:\s+e\s+hora)?(?:\s+da\s+infra[cç][aã]o)?)\D{0,20}(\d{2}\/\d{2}\/\d{4})/i) ?? pick(/(\d{2}\/\d{2}\/\d{4})/)),
    time: pick(/(?:hora(?:\s+da\s+infra[cç][aã]o)?\D{0,12}|\d{2}\/\d{2}\/\d{4}\D{1,6})((?:[01]\d|2[0-3])[:h][0-5]\d)/i)?.replace("h", ":"),
    indicateUntil: iso(pick(/(?:indica[cç][aã]o|identifica[cç][aã]o)[^0-9]{0,60}(\d{2}\/\d{2}\/\d{4})/i)),
    dueDate: iso(pick(/vencimento\D{0,20}(\d{2}\/\d{2}\/\d{4})/i)),
    amount: pick(/R\$\s*([\d.]+,\d{2})/)?.replace(/\./g, "").replace(",", "."),
    agency: pick(/\b(DETRAN[-/ ]?[A-Z]{2}|DER[-/ ]?[A-Z]{2}|PRF|DNIT|CET|EMDEC|SETTRAN|SMT)\b/i)?.toUpperCase(),
  };
}
