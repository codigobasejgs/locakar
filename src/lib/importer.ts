/** Item 07: do cabeçalho da planilha para o cadastro. Puro. A gravação e a conferência final são do banco (apply_import). */
import { docKind, isValidDoc, normalizeDoc } from "./utils";

export type ImportKind = "vehicles" | "clients" | "rentals" | "balances";
type FieldType = "text" | "plate" | "doc" | "date" | "money" | "int" | "year";
export interface ImportField { key: string; label: string; type: FieldType; required?: boolean; aliases: string[] }

export const IMPORT_KINDS: Record<ImportKind, { label: string; fields: ImportField[]; sample: string[] }> = {
  vehicles: {
    label: "Veículos", sample: ["Onix 1.0", "ABC1D23", "Chevrolet", "Onix", "2022", "Hatch", "120,00", "650,00", "45.320", "58.900,00", "15/03/2022"],
    fields: [
      { key: "name", label: "Nome", type: "text", required: true, aliases: ["veiculo", "carro", "descricao"] },
      { key: "plate", label: "Placa", type: "plate", required: true, aliases: ["placa do veiculo"] },
      { key: "brand", label: "Marca", type: "text", aliases: ["fabricante", "montadora"] },
      { key: "model", label: "Modelo", type: "text", aliases: ["versao"] },
      { key: "year", label: "Ano", type: "year", required: true, aliases: ["ano fabricacao", "ano modelo", "ano/modelo"] },
      { key: "category", label: "Categoria", type: "text", aliases: ["grupo", "tipo"] },
      { key: "dailyRate", label: "Diária", type: "money", aliases: ["valor diaria", "preco diaria"] },
      { key: "weeklyRate", label: "Semanal", type: "money", aliases: ["valor semanal", "semana"] },
      { key: "odometer", label: "Quilometragem", type: "int", aliases: ["km", "km atual", "hodometro"] },
      { key: "purchaseValue", label: "Valor de compra", type: "money", aliases: ["custo", "valor pago", "compra"] },
      { key: "purchaseDate", label: "Data de compra", type: "date", aliases: ["comprado em", "aquisicao"] },
      { key: "renavam", label: "Renavam", type: "text", aliases: [] }, { key: "chassis", label: "Chassi", type: "text", aliases: [] }, { key: "color", label: "Cor", type: "text", aliases: [] },
    ],
  },
  clients: {
    label: "Clientes", sample: ["Maria Souza", "529.982.247-25", "(11) 99999-0000", "maria@exemplo.com", "13000-000", "Rua A", "10", "Centro", "Campinas", "SP"],
    fields: [
      { key: "name", label: "Nome", type: "text", required: true, aliases: ["cliente", "locatario", "razao social", "nome completo"] },
      { key: "document", label: "CPF/CNPJ", type: "doc", required: true, aliases: ["cpf", "cnpj", "documento"] },
      { key: "phone", label: "Telefone", type: "text", aliases: ["celular", "whatsapp", "fone", "contato"] },
      { key: "email", label: "E-mail", type: "text", aliases: ["email"] },
      { key: "cep", label: "CEP", type: "text", aliases: [] }, { key: "street", label: "Rua", type: "text", aliases: ["endereco", "logradouro"] }, { key: "number", label: "Número", type: "text", aliases: ["num", "nº"] },
      { key: "neighborhood", label: "Bairro", type: "text", aliases: [] }, { key: "city", label: "Cidade", type: "text", aliases: ["municipio"] }, { key: "state", label: "UF", type: "text", aliases: ["estado"] },
      { key: "cnhNumber", label: "CNH", type: "text", aliases: ["numero cnh", "habilitacao"] }, { key: "cnhExpiry", label: "Validade da CNH", type: "date", aliases: ["vencimento cnh"] }, { key: "notes", label: "Observações", type: "text", aliases: ["obs"] },
    ],
  },
  rentals: {
    label: "Contratos em andamento", sample: ["529.982.247-25", "ABC1D23", "01/12/2026", "", "650,00", "Semanal", "1.000,00", "45.000"],
    fields: [
      { key: "document", label: "CPF/CNPJ do cliente", type: "doc", required: true, aliases: ["cpf", "cnpj", "documento", "cliente"] },
      { key: "plate", label: "Placa", type: "plate", required: true, aliases: ["veiculo"] },
      { key: "startDate", label: "Início", type: "date", required: true, aliases: ["data inicio", "retirada"] },
      { key: "endDate", label: "Fim", type: "date", aliases: ["data fim", "devolucao", "termino"] },
      { key: "amount", label: "Valor da parcela", type: "money", required: true, aliases: ["valor", "semanal", "mensal", "aluguel"] },
      { key: "contractType", label: "Periodicidade", type: "text", aliases: ["tipo", "plano"] },
      { key: "deposit", label: "Caução", type: "money", aliases: ["garantia", "deposito"] }, { key: "kmStart", label: "KM inicial", type: "int", aliases: ["km retirada"] },
    ],
  },
  balances: {
    label: "Saldos em aberto", sample: ["529.982.247-25", "30/11/2026", "320,50"],
    fields: [
      { key: "document", label: "CPF/CNPJ do cliente", type: "doc", required: true, aliases: ["cpf", "cnpj", "documento", "cliente"] },
      { key: "dueDate", label: "Vencimento", type: "date", required: true, aliases: ["data", "vence em"] },
      { key: "amount", label: "Saldo", type: "money", required: true, aliases: ["valor", "saldo devedor", "em aberto"] },
    ],
  },
};

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9/]+/g, " ").trim();

/** Sugere a coluna de cada campo pelo nome do cabeçalho. A pessoa confere e pode trocar. */
export function suggestMapping(kind: ImportKind, header: string[]): Record<string, number> {
  const cols = header.map(fold), used = new Set<number>(), map: Record<string, number> = {};
  const take = (key: string, test: (c: string) => boolean) => { if (key in map) return; const i = cols.findIndex((c, n) => !used.has(n) && c && test(c)); if (i >= 0) { map[key] = i; used.add(i); } };
  const fields = IMPORT_KINDS[kind].fields, names = (f: ImportField) => [f.label, ...f.aliases].map(fold);
  for (const f of fields) take(f.key, (c) => names(f).includes(c));
  for (const f of fields) take(f.key, (c) => names(f).some((n) => n.length > 3 && c.startsWith(n)));
  return map;
}

/** "1.234,56", "R$ 1234,5", "1234.56" → número. Ambíguo como "1.234" é milhar (padrão brasileiro). */
export function brNumber(v: string): number | null {
  const t = v.replace(/[R$\s]|km/gi, "");
  if (!/^-?\d[\d.,]*$/.test(t)) return null;
  const n = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : /^\-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "") : t;
  return Number.isFinite(Number(n)) ? Number(n) : null;
}
/** dd/mm/aaaa, dd-mm-aa ou aaaa-mm-dd; confere se o dia existe. */
export function brDate(v: string): string | null {
  const br = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:\s.*)?$/), iso = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/);
  const [y, m, d] = br ? [Number(br[3].length === 2 ? `20${br[3]}` : br[3]), Number(br[2]), Number(br[1])] : iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : [0, 0, 0];
  const x = new Date(Date.UTC(y, m - 1, d));
  return y > 1900 && x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null;
}

export interface PreviewRow { line: number; data: Record<string, unknown>; errors: string[]; duplicate?: string }
export interface Existing { plates: Set<string>; docs: Set<string> }

/** Converte, valida e marca repetidos dentro do arquivo e já cadastrados. Linha com erro não é enviada. */
export function previewRows(kind: ImportKind, rows: string[][], mapping: Record<string, number>, existing: Existing): PreviewRow[] {
  const seen = new Set<string>();
  return rows.map((row, i) => {
    const data: Record<string, unknown> = {}, errors: string[] = [];
    for (const f of IMPORT_KINDS[kind].fields) {
      const raw = (mapping[f.key] == null || mapping[f.key] < 0 ? "" : (row[mapping[f.key]] ?? "")).trim();
      if (!raw) { if (f.required) errors.push(`${f.label} vazio(a)`); continue; }
      if (f.type === "text") data[f.key] = raw.slice(0, 300);
      else if (f.type === "plate") { const p = raw.toUpperCase().replace(/[^A-Z0-9]/g, ""); data[f.key] = p; if (!/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(p)) errors.push(`Placa inválida: ${raw}`); }
      else if (f.type === "doc") {
        // Planilhas apagam zeros à esquerda de CPF e CNPJ numéricos: completa só quando o dígito confere.
        const d = normalizeDoc(raw), fixed = /^\d+$/.test(d) ? [d.padStart(11, "0"), d.padStart(14, "0")].find((x) => isValidDoc(x, x.length === 11 ? "cpf" : "cnpj")) : undefined, value = docKind(d) ? d : (fixed ?? d), k = docKind(value);
        data[f.key] = value; if (!k || !isValidDoc(value, k)) errors.push(`CPF/CNPJ inválido: ${raw}`);
      } else if (f.type === "date") { const d = brDate(raw); if (d) data[f.key] = d; else errors.push(`${f.label}: data inválida (${raw})`); }
      else { const n = brNumber(raw); if (n == null || n < 0) errors.push(`${f.label}: número inválido (${raw})`); else if (f.type === "money") data[f.key] = Math.round(n * 100) / 100; else data[f.key] = Math.round(n); if (f.type === "year" && n != null && (n < 1950 || n > 2100)) errors.push(`Ano inválido: ${raw}`); }
    }
    if (data.endDate && data.startDate && (data.endDate as string) < (data.startDate as string)) errors.push("Fim antes do início");
    if (kind === "rentals" && !errors.length) {
      const period = { diaria: "daily", semanal: "weekly", quinzenal: "biweekly", mensal: "monthly" }[fold(String(data.contractType ?? "semanal"))] ?? "weekly";
      data.billing = { period, amount: data.amount, firstDue: data.startDate, ...(data.endDate ? { until: data.endDate } : {}), rolling: true, lateFeePercent: 0, interestPercent: 0, interestPeriod: "daily", graceDays: 0, autoSend: false, remindDaysBefore: 1 };
    }
    const id = kind === "vehicles" ? String(data.plate) : kind === "clients" ? String(data.document) : JSON.stringify([data.document, data.plate, data.startDate ?? data.dueDate, data.amount]);
    let duplicate: string | undefined;
    if (!errors.length) {
      if (seen.has(id)) duplicate = "Repetido neste arquivo";
      else if (kind === "vehicles" ? existing.plates.has(id) : kind === "clients" && existing.docs.has(id)) duplicate = "Já cadastrado";
      seen.add(id);
      if (kind === "rentals" && !existing.plates.has(String(data.plate))) errors.push("Veículo não cadastrado: importe os veículos antes");
      if ((kind === "rentals" || kind === "balances") && !existing.docs.has(String(data.document))) errors.push("Cliente não cadastrado: importe os clientes antes");
    }
    return { line: i + 2, data, errors, duplicate };
  });
}
export const templateCSV = (kind: ImportKind) => `﻿${IMPORT_KINDS[kind].fields.map((f) => f.label).join(";")}\r\n${IMPORT_KINDS[kind].fields.map((_, i) => IMPORT_KINDS[kind].sample[i] ?? "").join(";")}\r\n`;
