/**
 * Card do autoatendimento / Copiloto → botões nativos completos da Evolution API v2 (puro).
 * - 1 a 3 opções: `sendButtons` (1 bolha com até 3 botões clicáveis).
 * - 4 a 30 opções: `sendCarousel` (1 única mensagem com cards deslizáveis de até 3 botões cada,
 *   mostrando TODOS os botões de uma só vez, sem precisar clicar em "Mais opções").
 * - Reserva: se o envio interativo falhar, envia o menu completo em texto numerado.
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
export const MAX_CAROUSEL_CARDS = 10;
export const MAX_INTERACTIVE_OPTIONS = MAX_REPLY_BUTTONS * MAX_CAROUSEL_CARDS; // 30 botões

/** Todas as opções do card, na ordem exata em que aparecem (mesma ordem para resposta por número "1", "2"...). */
export function cardOptions(c: CardLike): CardOption[] {
  const raw = c.sections?.flatMap((s) => s.rows) ?? c.buttons ?? [];
  const seen = new Set<string>();
  const out: CardOption[] = [];
  for (const o of raw) {
    if (!o?.id || seen.has(o.id)) continue;
    seen.add(o.id);
    out.push(o);
    if (out.length >= MAX_INTERACTIVE_OPTIONS) break;
  }
  return out;
}

/** Remove a lista numerada anexada por `toCard`/`render` para que a bolha com botões fique limpa. */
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

/**
 * Títulos de 1 a 20 caracteres sem repetição dentro do mesmo card (exigência do validador V2 da Evolution).
 */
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

/** Agrupa as opções em blocos de até 3 botões para o carrossel, respeitando seções temáticas quando já cabem. */
export function groupIntoCards(c: CardLike): { title: string; rows: CardOption[] }[] {
  const seen = new Set<string>();
  const takeUnique = (rows: CardOption[]) =>
    rows.filter((r) => {
      if (!r?.id || seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });

  const sections = (c.sections ?? []).map((s) => ({ title: s.title, rows: takeUnique(s.rows) })).filter((s) => s.rows.length > 0);
  if (sections.length > 1 && sections.every((s) => s.rows.length <= MAX_REPLY_BUTTONS)) {
    return sections.slice(0, MAX_CAROUSEL_CARDS);
  }

  const flat = sections.length ? sections.flatMap((s) => s.rows) : takeUnique(c.buttons ?? []);
  const cards: { title: string; rows: CardOption[] }[] = [];
  for (let i = 0; i < flat.length && cards.length < MAX_CAROUSEL_CARDS; i += MAX_REPLY_BUTTONS) {
    const chunk = flat.slice(i, i + MAX_REPLY_BUTTONS);
    const singleTitle = sections.length === 1 && sections[0].title && sections[0].title !== "Opções" ? sections[0].title : "Opções";
    const totalPages = Math.min(MAX_CAROUSEL_CARDS, Math.ceil(flat.length / MAX_REPLY_BUTTONS));
    cards.push({ title: totalPages > 1 ? `${singleTitle} (${cards.length + 1}/${totalPages})` : singleTitle, rows: chunk });
  }
  return cards;
}

export type EvolutionButtonBlock = {
  body: Record<string, unknown>;
  buttons: CardOption[];
  summaryText: string;
};

export type EvolutionInteractiveRequest = {
  path: "sendButtons";
  blocks: EvolutionButtonBlock[];
  allOptions: CardOption[];
};

/**
 * Monta os blocos `sendButtons` compatíveis com TODOS os celulares (Android, iOS e WhatsApp Web):
 * - Nunca usa `sendCarousel` sem mídia (que exibe "Esta mensagem não é compatível com esta versão do WhatsApp").
 * - Até 3 opções → 1 único `sendButtons`.
 * - 4..30 opções → blocos temáticos de até 3 botões `sendButtons` enviados juntos, mostrando todos os botões
 *   de uma vez, sem "Mais opções" e com "Falar com atendente" logo no 1º bloco.
 */
export function evolutionInteractive(c: CardLike, number: string): EvolutionInteractiveRequest | null {
  const allOptions = cardOptions(c);
  if (!allOptions.length) return null;
  const clean = stripNumberedTail(c.text) || "Escolha uma opção:";

  if (allOptions.length <= MAX_REPLY_BUTTONS) {
    const buttons = uniqueButtonTitles(allOptions).map((b) => ({ type: "reply", displayText: b.displayText, id: b.id }));
    return {
      path: "sendButtons",
      allOptions,
      blocks: [
        {
          buttons: allOptions,
          summaryText: clean,
          body: {
            number,
            title: "",
            description: clip(clean, 1024),
            footer: "Toque em um botão abaixo.",
            buttons,
          },
        },
      ],
    };
  }

  const groups = groupIntoCards(c);
  const blocks: EvolutionButtonBlock[] = groups.map((g, idx) => {
    const details = g.rows.map((r) => `• *${r.title}*${r.description ? ` — ${r.description}` : ""}`).join("\n");
    const header = g.title ? `*${g.title}*\n${details}` : details;
    const desc = idx === 0 ? `${clean}\n\n${header}` : header;
    const buttons = uniqueButtonTitles(g.rows).map((b) => ({ type: "reply", displayText: b.displayText, id: b.id }));
    return {
      buttons: g.rows,
      summaryText: desc,
      body: {
        number,
        title: "",
        description: clip(desc, 1024),
        footer: idx === 0 ? "Toque em qualquer botão:" : `Bloco ${idx + 1} de ${groups.length}`,
        buttons,
      },
    };
  });

  return {
    path: "sendButtons",
    allOptions,
    blocks,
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
 * Garante que "🙋 Falar com atendente" esteja no PRIMEIRO card dos menus principais (`c:*` ou `v:*`),
 * para que o cliente fale com a equipe em 1 toque sem precisar navegar por várias opções.
 */
export function withHumanOption<C extends CardLike>(c: C): C {
  const opts = cardOptions(c);
  const isMainMenu = opts.some((o) => o.id.startsWith("c:") || o.id.startsWith("v:"));
  if (!isMainMenu || opts.some((o) => o.id === HUMAN_ID) || opts.length >= MAX_INTERACTIVE_OPTIONS) return c;
  if (c.sections?.length) {
    const first = c.sections[0];
    if (first.rows.length < MAX_REPLY_BUTTONS) {
      return { ...c, sections: [{ ...first, rows: [...first.rows, HUMAN_OPT] }, ...c.sections.slice(1)] };
    }
    // Se o 1º card já tem 3 itens, coloca o Atendente como 3º botão do 1º card e empurra o excedente para o próximo.
    const displaced = first.rows[MAX_REPLY_BUTTONS - 1];
    const head = { ...first, rows: [...first.rows.slice(0, MAX_REPLY_BUTTONS - 1), HUMAN_OPT] };
    const rest = c.sections.slice(1);
    const tail = rest.length ? [{ ...rest[0], rows: [displaced, ...rest[0].rows] }, ...rest.slice(1)] : [{ title: "Mais serviços", rows: [displaced] }];
    return { ...c, sections: [head, ...tail] };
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
