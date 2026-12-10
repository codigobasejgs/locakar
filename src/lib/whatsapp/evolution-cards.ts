/**
 * Card do autoatendimento → corpo da Evolution API v2 (puro; testado em scripts/check-evolution-cards.ts).
 * Botões nativos: sendButtons (até 3, tipo "reply") e sendList (seções com rowId).
 * A Evolution 2.3.7 com Baileys pode recusar ou não entregar botões/listas (issue #2390): o envio sempre tem
 * o texto numerado como reserva, e o cliente pode responder tocando no botão ou digitando o número.
 */
export interface CardLike {
  text: string;
  buttons?: { id: string; title: string }[];
  sections?: { title: string; rows: { id: string; title: string; description?: string }[] }[];
  buttonText?: string;
}

export const MAX_REPLY_BUTTONS = 3;

/** Opções do card, na ordem em que aparecem (a mesma usada para "1", "2", ...). */
export const cardOptions = (c: CardLike) => c.sections?.flatMap((s) => s.rows) ?? c.buttons ?? [];

/** Texto com as opções numeradas (reserva quando o botão nativo não funciona). Não duplica se já vier numerado. */
export function numberedText(c: CardLike) {
  const opts = cardOptions(c);
  if (!opts.length || /\n1\. /.test(c.text)) return c.text;
  return `${c.text}\n\n${opts.map((o, i) => `${i + 1}. ${o.title}`).join("\n")}\n_Responda com o número._`;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Corpo do sendButtons / sendList, ou null quando o card é só texto. */
export function evolutionInteractive(c: CardLike, number: string): { path: "sendButtons" | "sendList"; body: Record<string, unknown> } | null {
  if (c.sections?.length) {
    return {
      path: "sendList",
      body: {
        number,
        title: "Atendimento",
        description: clip(c.text, 1024),
        buttonText: clip(c.buttonText || "Ver opções", 20),
        footerText: "Toque para escolher ou responda com o número.",
        sections: c.sections.map((s) => ({
          title: clip(s.title, 24),
          rows: s.rows.map((r) => ({ title: clip(r.title, 24), description: r.description ? clip(r.description, 72) : undefined, rowId: r.id })),
        })),
      },
    };
  }
  if (c.buttons?.length && c.buttons.length <= MAX_REPLY_BUTTONS) {
    return {
      path: "sendButtons",
      body: {
        number,
        title: "Atendimento",
        description: clip(c.text, 1024),
        footer: "Toque para escolher ou responda com o número.",
        buttons: c.buttons.map((b) => ({ type: "reply", displayText: clip(b.title, 20), id: b.id })),
      },
    };
  }
  return null;
}

/* ---------- Atendimento humano ---------- */

export const HUMAN_ID = "human";
const HUMAN_ROW = { id: HUMAN_ID, title: "🙋 Falar com atendente", description: "Uma pessoa da equipe responde" };

/** Toque em "Falar com atendente" ou texto pedindo uma pessoa. */
export function isHumanRequest(ev: { kind: string; id?: string; text?: string }) {
  if (ev.kind === "action") return ev.id === HUMAN_ID;
  if (ev.kind === "text") return /^(atendente|humano|pessoa|falar com (um |uma )?(atendente|pessoa|humano))$/i.test((ev.text ?? "").trim());
  return false;
}

/**
 * Acrescenta "Falar com atendente" em menus de lista (onde cabe). Botões já têm até 3 e não mudam;
 * cards só de texto também não mudam.
 */
export function withHumanOption<C extends CardLike>(c: C): C {
  if (!c.sections?.length) return c;
  const rows = c.sections.flatMap((s) => s.rows);
  if (rows.some((r) => r.id === HUMAN_ID) || rows.length >= 10) return c;
  const sections = c.sections.map((s, i) => (i === c.sections!.length - 1 ? { ...s, rows: [...s.rows, HUMAN_ROW] } : s));
  return { ...c, sections };
}

/** Telefones de teste (dígitos) normalizados: "(11) 9 9999-0000" → "5511999990000". Vazios e inválidos saem. */
export function normalizeTestPhones(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    let d = raw.replace(/\D/g, "");
    if (d.length === 10 || d.length === 11) d = `55${d}`;
    if (/^\d{12,13}$/.test(d)) out.add(d);
    if (out.size >= 10) break;
  }
  return [...out];
}

/**
 * Números equivalentes no Brasil (com e sem o 9º dígito do celular): o WhatsApp às vezes informa
 * 55 11 9xxxx-xxxx e às vezes 55 11 xxxx-xxxx para o mesmo contato.
 */
export function phoneVariants(phone: string): string[] {
  const d = phone.replace(/\D/g, "");
  const m = /^55(\d{2})(9?)(\d{8})$/.exec(d);
  if (!m) return [d];
  return [...new Set([`55${m[1]}9${m[3]}`, `55${m[1]}${m[3]}`])];
}

/** A conversa está na lista de teste? (compara com e sem o 9º dígito) */
export const isTestPhone = (phone: string | null | undefined, list: string[]) =>
  Boolean(phone) && phoneVariants(phone!).some((v) => list.some((t) => phoneVariants(t).includes(v)));
