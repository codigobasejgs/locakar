/**
 * Card do autoatendimento / Copiloto → 1 ÚNICA mensagem interativa na Evolution API v2 (mesmo padrão do Tubarão V2):
 * - 1 a 3 opções: `POST /message/sendButtons/<inst>` (1 mensagem com até 3 botões `reply` direto na bolha).
 * - 4 a 10 opções: `POST /message/sendList/<inst>` (1 única mensagem `SINGLE_SELECT` V2 com todas as até 10 opções
 *   organizadas por seção, sem "Mais opções", sem múltiplas mensagens e 100% compatível com Android, iOS e Web).
 * - Reserva: se o envio interativo falhar, envia 1 única mensagem em texto numerado.
 */
export interface CardOption {
  id: string;
  title: string;
  description?: string;
}

export interface CardSection {
  title: string;
  rows: CardOption[];
}

export interface CardLike {
  text: string;
  buttons?: CardOption[];
  sections?: CardSection[];
  buttonText?: string;
}

export const MAX_REPLY_BUTTONS = 3;
export const MAX_LIST_ROWS = 10; // limite oficial LIMITS.maxRowsTotal do motor INTERACTIVE_V2

/** Opções únicas do card (até 10, na mesma ordem usada para resposta por número "1", "2"...). */
export function cardOptions(c: CardLike): CardOption[] {
  const raw = c.sections?.flatMap((s) => s.rows) ?? c.buttons ?? [];
  const seen = new Set<string>();
  const out: CardOption[] = [];
  for (const o of raw) {
    if (!o?.id || seen.has(o.id)) continue;
    seen.add(o.id);
    out.push(o);
    if (out.length >= MAX_LIST_ROWS) break;
  }
  return out;
}

/** Remove a lista numerada anexada por `toCard`/`render` para que a mensagem interativa não duplique texto. */
export function stripNumberedTail(text: string): string {
  return text.replace(/\n\n1\. [\s\S]*?\n_Responda com o número[^_]*_$/u, "").trim();
}

/** Texto com todas as opções numeradas (reserva caso o envio interativo falhe, ou quando botões estão desligados). */
export function numberedText(c: CardLike): string {
  const opts = cardOptions(c);
  const base = stripNumberedTail(c.text) || c.text;
  if (!opts.length || /\n1\. /.test(base)) return base;
  return `${base}\n\n${opts.map((o, i) => `${i + 1}. ${o.title}${o.description ? ` — ${o.description}` : ""}`).join("\n")}\n_Responda com o número._`;
}

const clip = (s: string, n: number) => {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > n ? `${clean.slice(0, n - 1).trimEnd()}…` : clean;
};

/** Títulos de 1 a 20 caracteres sem repetição (exigência do validateV2Buttons da Evolution V2). */
export function uniqueButtonTitles(buttons: CardOption[]): { id: string; displayText: string }[] {
  const used = new Set<string>();
  return buttons.slice(0, MAX_REPLY_BUTTONS).map((b, idx) => {
    const base = clip(b.title || `Opção ${idx + 1}`, 20) || `Opção ${idx + 1}`;
    let candidate = base;
    let n = 2;
    while (used.has(candidate.toLowerCase())) {
      const suffix = ` ${n++}`;
      candidate = `${clip(base, 20 - suffix.length)}${suffix}`;
    }
    used.add(candidate.toLowerCase());
    return { id: b.id.slice(0, 256), displayText: candidate };
  });
}

export type EvolutionInteractiveRequest = {
  path: "sendButtons" | "sendList";
  /** Texto excedente (> 960 chars) enviado antes, se houver, para respeitar LIMITS.maxBodyText = 1024. */
  overflowHead: string | null;
  body: Record<string, unknown>;
  allOptions: CardOption[];
};

/** Divide corpo muito longo (> 960 chars) para nunca estourar LIMITS.maxBodyText (1024) da Evolution V2. */
function splitBody(text: string, max = 960): [string | null, string] {
  const clean = text.trim() || "Escolha uma opção:";
  if (clean.length <= max) return [null, clean];
  const cut = clean.length - max;
  const nl = clean.indexOf("\n", cut);
  if (nl > 0 && nl < clean.length - 20) {
    const head = clean.slice(0, nl).trim();
    const tail = clean.slice(nl + 1).trim();
    if (head && tail && tail.length <= max) return [head, tail];
  }
  return [clean.slice(0, clean.length - max).trim(), clean.slice(-max).trim()];
}

/**
 * Monta 1 ÚNICA mensagem interativa compatível com o motor INTERACTIVE_V2 da Evolution:
 * - 1..3 opções → `sendButtons` (botões clicáveis direto na bolha);
 * - 4..10 opções → `sendList` (menu completo em 1 única mensagem, respeitando todos os limites estritos V2:
 *   section.title <= 24, row.title <= 24, row.description <= 72, buttonText <= 20, maxRowsTotal <= 10).
 */
export function evolutionInteractive(c: CardLike, number: string): EvolutionInteractiveRequest | null {
  const allOptions = cardOptions(c);
  if (!allOptions.length) return null;
  const [overflowHead, cleanBody] = splitBody(stripNumberedTail(c.text) || "Escolha uma opção:");

  if (allOptions.length <= MAX_REPLY_BUTTONS) {
    const buttons = uniqueButtonTitles(allOptions).map((b) => ({ type: "reply", displayText: b.displayText, id: b.id }));
    return {
      path: "sendButtons",
      overflowHead,
      allOptions,
      body: {
        number,
        title: "",
        description: cleanBody,
        footer: "Toque em uma opção abaixo",
        buttons,
      },
    };
  }

  let remaining = MAX_LIST_ROWS;
  const seenIds = new Set<string>();
  const rawSections: CardSection[] = c.sections?.length ? c.sections : [{ title: "Opções", rows: allOptions }];
  const sections = rawSections
    .slice(0, 10)
    .map((s, si) => {
      const rows = (s.rows ?? [])
        .filter((r) => {
          if (remaining <= 0 || !r?.id || seenIds.has(r.id)) return false;
          seenIds.add(r.id);
          remaining--;
          return true;
        })
        .map((r, ri) => ({
          title: clip(r.title || `Opção ${ri + 1}`, 24) || `Opção ${ri + 1}`,
          rowId: r.id.slice(0, 256),
          ...(r.description?.trim() ? { description: clip(r.description, 72) } : {}),
        }));
      return {
        title: clip(s.title || `Menu ${si + 1}`, 24) || `Menu ${si + 1}`,
        rows,
      };
    })
    .filter((s) => s.rows.length > 0);

  return {
    path: "sendList",
    overflowHead,
    allOptions,
    body: {
      number,
      title: "",
      description: cleanBody,
      footerText: "Toque no botão abaixo para escolher",
      buttonText: clip(c.buttonText || "Abrir menu", 20) || "Abrir menu",
      sections,
    },
  };
}

/* ---------- Atendimento humano ---------- */

export const HUMAN_ID = "human";
const HUMAN_OPT: CardOption = { id: HUMAN_ID, title: "🙋 Falar com atendente", description: "Atendimento humano da equipe" };

/** Toque em "Falar com atendente" ou texto pedindo uma pessoa. */
export function isHumanRequest(ev: { kind: string; id?: string; text?: string }) {
  if (ev.kind === "action") return ev.id === HUMAN_ID;
  if (ev.kind === "text") return /^(atendente|humano|pessoa|suporte|falar com (um |uma )?(atendente|pessoa|humano))$/i.test((ev.text ?? "").trim());
  return false;
}

/**
 * Garante que "🙋 Falar com atendente" esteja presente nos menus principais (`c:*` ou `v:*`) dentro do limite de 10 opções.
 */
export function withHumanOption<C extends CardLike>(c: C): C {
  const opts = cardOptions(c);
  const isMainMenu = opts.some((o) => o.id.startsWith("c:") || o.id.startsWith("v:"));
  if (!isMainMenu || opts.some((o) => o.id === HUMAN_ID) || opts.length >= MAX_LIST_ROWS) return c;
  if (c.sections?.length) {
    const sections = c.sections.map((s, i) => (i === c.sections!.length - 1 ? { ...s, rows: [...s.rows, HUMAN_OPT] } : s));
    return { ...c, sections };
  }
  return { ...c, buttons: [...(c.buttons ?? []), HUMAN_OPT] };
}

/* ---------- Controle de ativação por conversa / telefone ---------- */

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

export function phoneVariants(phone: string): string[] {
  const d = phone.replace(/\D/g, "");
  const m = /^55(\d{2})(9?)(\d{8})$/.exec(d);
  if (!m) return [d];
  return [...new Set([`55${m[1]}9${m[3]}`, `55${m[1]}${m[3]}`])];
}

export const isTestPhone = (phone: string | null | undefined, list: string[]) =>
  Boolean(phone) && phoneVariants(phone!).some((v) => list.some((t) => phoneVariants(t).includes(v)));

export function isEvolutionButtonsActive(enabled: boolean | undefined, phones: string[] | undefined, phone: string | null | undefined): boolean {
  if (!enabled) return false;
  if (!phones?.length) return true;
  return isTestPhone(phone, phones);
}
