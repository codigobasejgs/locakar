/**
 * Autoatendimento completo do cliente no WhatsApp: máquina de estados determinística (sem IA).
 * Puro: dados e efeitos chegam por `ports` (webhook, simulador e testes usam o mesmo fluxo).
 * - Quando `cfg.emailOtp` está ativo (padrão em produção): TODA consulta ou ação exige validação dupla
 *   pelo número do WhatsApp + e-mail cadastrado + token de 6 dígitos enviado por e-mail, garantindo
 *   que o cliente só veja e movimente o que pertence exclusivamente ao cadastro dele.
 * - Menus estruturados em seções de até 3 botões (renderizados em carrossel/botões nativos sem "Mais opções",
 *   com "Falar com atendente" visível logo no 1º card).
 */
import { addDays, formatCurrency, formatDate, formatNumber } from "../utils";
import type { Opt, Reply } from "../copilot/flow";
import { isMenuCommand, type CopilotEvent } from "../copilot/parse";
import { DOCUMENT_KIND, INCIDENT_CATEGORY, INCIDENT_STATUS, PHOTO_SLOTS, REVIEW_STATUS, TENANT_INSPECTION_KIND, TENANT_INSPECTION_STATUS } from "../tenant";
import { FUEL_LABEL } from "../contract";
import { GATEWAYS, isGateway, type GatewayId } from "../gateways";
import { firstName, pickByCpf, pickByEmail, pinMatches, type ClientRef } from "./identify";
import { OTP_COOLDOWN_MS, maskEmail, normalizeEmail, verifyOtp } from "./otp";

export type { Opt, Reply };
export interface CustomerSession { step: string; data: Record<string, unknown>; clientId: string | null; verified: boolean; locked: boolean }
export interface CustomerConfig {
  orgName: string;
  appUrl: string;
  today: string;
  /** Autenticação obrigatória por Número + E-mail + Token enviado por e-mail em toda ação da conta. */
  emailOtp?: boolean;
  /** Plano com check-in periódico (ausente = liberado). */
  periodicCheckin?: boolean;
  methods: { asaasPix: boolean; asaasBoleto: boolean; infinitepay: boolean; pixManual: boolean; gateways?: GatewayId[] };
}
export interface OpenInstallment { rentalId: string; receiptId: string; label: string; dueDate: string; amount: number; total: number; daysLate: number; plate?: string }
export type PinResult = "verified" | "wrong" | "locked";
export type Media = { mimetype: string; data: string };
export interface RentalView {
  id: string; status: string; startDate: string; endDate: string; kmStart?: number | null;
  vehicle?: { name: string; plate: string; odometer?: number | null } | null;
  maintenance: { date: string; description: string; status: string }[];
  fines: { infractionDate: string; description: string; amount: number; status: string; dueDate: string }[];
  contract?: { processId: string; status: string; selfSignUrl?: string | null } | null;
}
export interface FleetItem { id: string; name: string; category?: string | null; dailyRate?: number | null; weeklyRate?: number | null }
export interface ReservationView { id: string; vehicleName: string; startDate: string; endDate: string; status: string }
export interface PaymentHistoryView {
  paidTotal: number;
  openTotal: number;
  paidCount: number;
  openCount: number;
  recentPaid: { label: string; paidAt: string; amount: number; plate?: string }[];
  proofs: { amount: number; date: string; status: string; rejectionReason?: string | null }[];
}
export interface FineView {
  id: string;
  noticeNumber: string;
  infractionDate: string;
  dueDate: string;
  driverIdDeadline?: string | null;
  discountDeadline?: string | null;
  description: string;
  amount: number;
  status: string;
  plate?: string;
}
export interface VehicleDetailsView {
  name: string;
  plate: string;
  year?: string;
  transmission?: string;
  fuel?: string;
  seats?: number | null;
  kmStart?: number | null;
  odometer?: number | null;
  maintenance: { date: string; description: string; status: string }[];
  inspections: { kind: string; km: number; fuel: string; status: string; adminNotes?: string | null; createdAt: string }[];
}
export interface IncidentView { id: string; category: string; description: string; status: string; adminNotes?: string | null; createdAt: string }
export interface DocumentView { kind: string; status: string; rejectionReason?: string | null; createdAt: string }
export interface RentalRequestView { id: string; vehicleName: string; planType: string; startDate: string; endDate: string; rateAmount: number; status: string; rejectionReason?: string | null; correctionNotes?: string | null }
export interface ProfileView { name: string; cpfMasked: string; email: string | null; phone: string; cnhMasked: string; cnhCategory: string | null; cnhExpiry: string | null }

export interface CustomerPorts {
  /** Clientes da locadora com este telefone (0 = visitante; >1 = ambíguo). */
  candidates(): Promise<ClientRef[]>;
  /** Parcelas em aberto do cliente identificado (valor atualizado calculado no servidor). */
  installments(clientId: string): Promise<OpenInstallment[]>;
  /** Registra tentativa de verificação (bloqueio após 5 erros fica no banco). */
  pin(clientId: string, ok: boolean): Promise<PinResult>;
  /** Envia código de 6 dígitos ao e-mail cadastrado do cliente e devolve o hash SHA-256 + validade. */
  sendEmailOtp?(clientId: string, email: string): Promise<{ hash: string; expiresAt: number }>;
  /** Revoga a verificação atual da sessão no banco (logout explícito pelo cliente). */
  revokeAuth?(clientId: string): Promise<void>;
  asaas(clientId: string, rentalId: string, receiptId: string, kind: "PIX" | "BOLETO"): Promise<{ pix?: string | null; invoiceUrl?: string | null; line?: string | null }>;
  infinitepay(clientId: string, rentalId: string, receiptId: string): Promise<{ url: string }>;
  gateway(clientId: string, provider: GatewayId, rentalId: string, receiptId: string): Promise<{ url: string }>;
  pixManual(clientId: string, rentalId: string, receiptId: string): Promise<{ code: string | null; key: string; name: string; amount: number }>;
  proof(clientId: string, rentalId: string, receiptId: string, media: Media): Promise<{ amount: number }>;
  /* Etapa 2 */
  rentals(clientId: string): Promise<RentalView[]>;
  incident(clientId: string, rentalId: string, category: string, description: string, photos: string[], requestId: string): Promise<{ id: string }>;
  upload(clientId: string, bucket: "ocorrencias" | "documentos" | "vistorias", media: Media, folder?: string): Promise<string>;
  document(clientId: string, kind: string, path: string): Promise<{ id: string }>;
  contractLink(clientId: string, processId: string): Promise<{ url: string }>;
  /* Etapa 3 */
  fleet(): Promise<FleetItem[]>;
  reservations(clientId: string): Promise<ReservationView[]>;
  reserve(clientId: string, vehicleId: string, startDate: string, endDate: string): Promise<{ vehicleName: string }>;
  cancelReservation(clientId: string, id: string): Promise<void>;
  lead(name: string, vehicleId: string | null, startDate: string | null, endDate: string | null): Promise<void>;
  /* Paridade completa com o Aplicativo */
  paymentHistory?(clientId: string): Promise<PaymentHistoryView>;
  fines?(clientId: string): Promise<FineView[]>;
  vehicleDetails?(clientId: string): Promise<VehicleDetailsView | null>;
  incidentsList?(clientId: string): Promise<IncidentView[]>;
  documentsList?(clientId: string): Promise<DocumentView[]>;
  submitInspection?(clientId: string, p: { rentalId: string; kind: string; km: number; fuel: string; notes: string | null; photos: Record<string, string>; requestId: string }): Promise<{ id: string }>;
  rentalRequests?(clientId: string): Promise<RentalRequestView[]>;
  createRentalRequest?(clientId: string, p: { vehicleId: string; planType: string; startDate: string; endDate: string; cnhNumber: string; cnhCategory: string; cnhExpiry: string; cnhFrontPath: string; cnhBackPath: string; addressProofPath: string; selfiePath: string }): Promise<{ id: string; vehicleName: string; rateAmount: number }>;
  profile?(clientId: string): Promise<ProfileView | null>;
}

const APP_ID = "app";
const HUMAN_BTN: Opt = { id: "human", title: "🙋 Falar com atendente" };
const MENU: Opt = { id: "menu", title: "🏠 Menu" };
const appBtn = (): Opt => ({ id: APP_ID, title: "📱 Abrir App Oficial" });
const MAX_ROWS = 10;
const MAX_INCIDENT_PHOTOS = 6;
const PLAN_LABELS: Record<string, string> = { daily: "Diário", weekly: "Semanal", monthly: "Mensal", annual: "Anual" };
const FINE_LABELS: Record<string, string> = { pending: "Em aberto", identify: "Indicar condutor", paid: "Paga", overdue: "Vencida", contested: "Contestada" };
const FUEL_BTNS: { id: string; key: string; title: string }[] = [
  { id: "insp_f:full", key: "full", title: "⛽ Cheio" },
  { id: "insp_f:three_quarters", key: "three_quarters", title: "⛽ 3/4" },
  { id: "insp_f:half", key: "half", title: "⛽ Meio tanque" },
  { id: "insp_f:quarter", key: "quarter", title: "⛽ 1/4" },
  { id: "insp_f:empty", key: "empty", title: "⛽ Reserva" },
];

/** Toda conclusão traz os botões diretos de ação + link do App Oficial. */
function done(cfg: CustomerConfig, text: string, extra: Opt[] = [], appUrl = cfg.appUrl): Reply {
  return { text: `${text}\n\n📱 *App Oficial da ${cfg.orgName}:* ${appUrl}\nAcompanhe tudo, pague e envie documentos pelo app.`, buttons: [...extra, appBtn(), MENU].slice(0, 3) };
}

/** Botões da cobrança automática: ids iguais aos do fluxo, então o toque cai direto no pagamento da parcela. */
export function chargeButtons(ref: string, m: CustomerConfig["methods"]): Opt[] {
  const pix = m.asaasPix ? `m:asaas_pix:${ref}` : m.pixManual ? `m:pixm:${ref}` : null;
  return [
    ...(pix ? [{ id: pix, title: "💳 Pagar Pix" }] : []),
    ...(m.infinitepay ? [{ id: `m:ip:${ref}`, title: "🔗 Cartão" }] : m.gateways?.length ? [{ id: `m:${m.gateways[0]}:${ref}`, title: "🔗 Cartão" }] : []),
    { id: APP_ID, title: "📱 Abrir App" },
  ];
}

/** "25/12", "25/12/2026" ou "2026-12-25" → ISO (ano corrente; se já passou, o próximo). */
export function parseDate(text: string, today: string): string | null {
  const t = text.trim();
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const br = t.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/);
  let y: number, m: number, d: number;
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (br) {
    [d, m] = [Number(br[1]), Number(br[2])];
    y = br[3] ? Number(br[3].length === 2 ? `20${br[3]}` : br[3]) : Number(today.slice(0, 4));
  } else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  let out = dt.toISOString().slice(0, 10);
  if (!iso && !br?.[3] && out < today) out = `${y + 1}${out.slice(4)}`;
  return out;
}

export async function handleCustomer(
  ev: CopilotEvent,
  session: CustomerSession,
  cfg: CustomerConfig,
  ports: CustomerPorts,
  media?: Media,
): Promise<{ replies: Reply[]; session: CustomerSession }> {
  const replies: Reply[] = [];
  const say = (r: Reply): void => { replies.push(r); };
  let next: CustomerSession = { ...session, step: "menu", data: {} };
  const keep = (step: string, data: Record<string, unknown> = {}) => { next = { ...next, step, data }; };
  const newReq = (prefix = "wa") => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  // Garante que somente cadastros cujo telefone bate com este número do WhatsApp sejam considerados.
  const candidates = await ports.candidates();
  let client: ClientRef | undefined;
  if (session.clientId) {
    client = candidates.find((c) => c.id === session.clientId);
    // Se o telefone não bate mais com o clientId da sessão, revoga imediatamente o acesso.
    if (!client) {
      next.clientId = null;
      next.verified = false;
    }
  }
  if (!client && !next.clientId) {
    if (candidates.length === 1) {
      client = candidates[0];
      next.clientId = client.id;
    } else if (candidates.length > 1 && !cfg.emailOtp && session.step !== "disambiguate") {
      keep("disambiguate");
      return { replies: [{ text: `Olá! Encontramos mais de um cadastro com este número na ${cfg.orgName}.\nDigite o seu *CPF completo* (só números) para continuar.` }], session: next };
    }
  }
  const getClientId = () => client?.id ?? null;

  const visitorMenu = () =>
    say({
      text: `Olá! 👋 Bem-vindo(a) à *${cfg.orgName}*.\nComo podemos ajudar?`,
      buttons: [
        { id: "v:fleet", title: "🚗 Carros disponíveis", description: "Veja a frota para alugar" },
        { id: "v:rent", title: "📅 Quero alugar", description: "Deixe seu interesse" },
        ...(cfg.emailOtp ? [HUMAN_BTN] : [{ id: APP_ID, title: "📱 Baixar o App", description: "Canal oficial do cliente" }]),
      ],
    });

  const clientMenu = () =>
    say({
      text: `Olá, ${firstName(client?.name ?? candidates[0]?.name)}! 👋\nCentral completa da *${cfg.orgName}* no WhatsApp. Todos os botões estão abaixo:`,
      sections: [
        {
          title: "1/4 • Principal e Atendente",
          rows: [
            { id: "c:pay", title: "💰 Pagar / 2ª via", description: "Pix, boleto ou cartão" },
            { id: "c:rental", title: "🚗 Minha locação", description: "Resumo, parcelas e status" },
            HUMAN_BTN,
          ],
        },
        {
          title: "2/4 • Recibos, Multas e Contrato",
          rows: [
            { id: "c:history", title: "🧾 Recibos e histórico", description: "Pagas e comprovantes" },
            { id: "c:fines", title: "⚠️ Minhas multas", description: "Autos, prazos e valores" },
            { id: "c:contract", title: "✍️ Contrato", description: "Assinar ou baixar PDF" },
          ],
        },
        {
          title: "3/4 • Veículo, Vistoria e Suporte",
          rows: [
            { id: "c:vehicle", title: "🔧 Meu veículo", description: "Ficha, KM e vistorias" },
            { id: "c:inspection", title: "📸 Fazer vistoria", description: "Fotos, KM e combustível" },
            { id: "c:incident", title: "🛠️ Ocorrências", description: "Acompanhar ou abrir nova" },
          ],
        },
        {
          title: "4/4 • Documentos, Reservas e Conta",
          rows: [
            { id: "c:docs", title: "📄 Documentos", description: "Status e envio de CNH" },
            { id: "c:reserve", title: "📅 Reservas e locação", description: "Reservar ou solicitar carro" },
            { id: "c:profile", title: "👤 Meu cadastro", description: "Dados e encerrar sessão" },
          ],
        },
      ],
    });

  const menu = () => (candidates.length ? clientMenu() : visitorMenu());

  /**
   * Validação de identidade:
   * - `cfg.emailOtp = true` (produção): exige Número do WhatsApp + E-mail cadastrado + Token de 6 dígitos enviado por e-mail.
   * - `cfg.emailOtp = false/undefined` (modo legado de testes): 4 primeiros dígitos do CPF.
   */
  const requireVerified = (resume: string): boolean => {
    if ((session.verified || next.verified) && getClientId()) return true;
    if (session.locked) {
      say(done(cfg, "🔒 Muitas tentativas incorretas. Por segurança, aguarde 30 minutos ou fale com um atendente.", [HUMAN_BTN]));
      return false;
    }
    if (cfg.emailOtp) {
      const withEmail = candidates.filter((c) => normalizeEmail(c.email));
      if (!withEmail.length) {
        say({
          text: `⚠️ Seu cadastro ainda não possui um *e-mail válido* para envio do código de segurança.\nToque em *Falar com atendente* para atualizar seu e-mail e liberar o acesso aos seus dados.`,
          buttons: [HUMAN_BTN, appBtn(), MENU],
        });
        return false;
      }
      const hint = withEmail.length === 1 ? ` (${maskEmail(withEmail[0].email)})` : "";
      keep("auth_email", { resume });
      say({
        text: `🔐 *Verificação de segurança*\nPara garantir que você veja somente os dados que são seus, digite o seu *e-mail cadastrado*${hint} para receber o código de acesso:`,
        buttons: [HUMAN_BTN, MENU],
      });
      return false;
    }
    keep("pin", { resume });
    say({ text: "🔐 Para sua segurança, digite os *4 primeiros dígitos do seu CPF*.", buttons: [MENU] });
    return false;
  };

  /* ---------------- Etapa 1: pagamentos e histórico ---------------- */
  const installmentList = async () => {
    const cid = getClientId()!;
    const list = await ports.installments(cid);
    if (!list.length) return say(done(cfg, "✅ Você não tem parcelas em aberto. Obrigado!", [{ id: "c:history", title: "🧾 Ver pagas" }]));
    const total = list.reduce((s, i) => s + i.total, 0);
    say({
      text: `💰 *Parcelas em aberto* (${list.length})\nTotal atualizado: ${formatCurrency(total)}${list.length > MAX_ROWS ? `\nMostrando as ${MAX_ROWS} mais antigas.` : ""}\n\nToque na parcela para pagar:`,
      list: { button: "Ver parcelas", rows: list.slice(0, MAX_ROWS).map((i) => ({ id: `pay:${i.rentalId}|${i.receiptId}`, title: `${i.label}${i.plate ? ` • ${i.plate}` : ""}`.slice(0, 24), description: `${formatCurrency(i.total)} · venc. ${formatDate(i.dueDate)}${i.daysLate ? ` · ${i.daysLate}d atraso` : ""}` })) },
    });
  };

  const paymentHistory = async () => {
    const cid = getClientId()!;
    if (!ports.paymentHistory) return installmentList();
    const h = await ports.paymentHistory(cid);
    const lines = [
      `🧾 *Pagamentos e Comprovantes*`,
      `✅ Pagas: ${h.paidCount} (${formatCurrency(h.paidTotal)})`,
      `⏳ Em aberto: ${h.openCount} (${formatCurrency(h.openTotal)})`,
      ...(h.recentPaid.length ? ["", "*Últimos pagamentos confirmados:*", ...h.recentPaid.slice(0, 5).map((p) => `• ${p.label}${p.plate ? ` (${p.plate})` : ""} — ${formatCurrency(p.amount)} em ${formatDate(p.paidAt)}`)] : []),
      ...(h.proofs.length
        ? [
            "",
            "*Comprovantes enviados:*",
            ...h.proofs.slice(0, 5).map((p) => `• ${formatDate(p.date)} · ${formatCurrency(p.amount)} — *${REVIEW_STATUS[p.status]?.label ?? p.status}*${p.rejectionReason ? ` (${p.rejectionReason})` : ""}`),
          ]
        : []),
    ];
    say(done(cfg, lines.join("\n"), h.openCount ? [{ id: "c:pay", title: "💰 Pagar parcela" }] : []));
  };

  const findInstallment = async (ref: string) => {
    const [r, rc] = ref.split("|");
    return (await ports.installments(getClientId()!)).find((i) => i.rentalId === r && i.receiptId === rc);
  };

  const methodChoice = async (ref: string) => {
    const i = await findInstallment(ref);
    if (!i) return say(done(cfg, "Esta parcela não está mais em aberto."));
    const m = cfg.methods;
    const opts: Opt[] = [
      ...(m.asaasPix ? [{ id: `m:asaas_pix:${ref}`, title: "⚡ Pix", description: "Código copia e cola" }] : []),
      ...(m.asaasBoleto ? [{ id: `m:asaas_boleto:${ref}`, title: "🧾 Boleto", description: "Linha digitável" }] : []),
      ...(m.infinitepay ? [{ id: `m:ip:${ref}`, title: "💳 Cartão ou Pix", description: "Link InfinitePay (até 12x)" }] : []),
      ...(m.gateways ?? []).map((g) => ({ id: `m:${g}:${ref}`, title: `💳 ${GATEWAYS[g].label.replace(/ \(.*\)$/, "")}`.slice(0, 24), description: "Pix, cartão até 12x ou boleto" })),
      ...(m.pixManual ? [{ id: `m:pixm:${ref}`, title: "📲 Pix + comprovante", description: "Envie o comprovante aqui" }] : []),
    ];
    if (!opts.length) return say(done(cfg, "No momento o pagamento online está indisponível. Fale com a locadora.", [HUMAN_BTN]));
    say({ text: `🧾 *${i.label}*${i.plate ? ` · ${i.plate}` : ""}\nVencimento: ${formatDate(i.dueDate)}${i.daysLate ? ` (${i.daysLate} dia(s) de atraso)` : ""}\nValor: ${formatCurrency(i.amount)}${i.total !== i.amount ? `\n*Total atualizado: ${formatCurrency(i.total)}* (multa/juros)` : ""}\n\nComo deseja pagar?`, list: { button: "Formas de pagamento", rows: opts } });
  };

  const pay = async (method: string, ref: string) => {
    const cid = getClientId()!;
    const [rentalId, receiptId] = ref.split("|");
    const i = await findInstallment(ref);
    if (!i) return say(done(cfg, "Esta parcela não está mais em aberto."));
    const enabled = method === "asaas_pix" ? cfg.methods.asaasPix : method === "asaas_boleto" ? cfg.methods.asaasBoleto : method === "ip" ? cfg.methods.infinitepay : method === "pixm" ? cfg.methods.pixManual : isGateway(method) ? Boolean(cfg.methods.gateways?.includes(method)) : false;
    if (!enabled) return methodChoice(ref);
    if (method === "asaas_pix" || method === "asaas_boleto") {
      const r = await ports.asaas(cid, rentalId, receiptId, method === "asaas_pix" ? "PIX" : "BOLETO");
      if (method === "asaas_pix" && r.pix) {
        say({ text: `⚡ *Pix — ${formatCurrency(i.total)}*\nCopie o código abaixo e cole no app do seu banco (Pix copia e cola):` });
        say({ text: r.pix });
        return say(done(cfg, "✅ Assim que o pagamento cair, a baixa é automática e você recebe a confirmação."));
      }
      return say(done(cfg, `🧾 *Boleto — ${formatCurrency(i.total)}*${r.line ? `\nLinha digitável:\n${r.line}` : ""}${r.invoiceUrl ? `\n\nBoleto/fatura: ${r.invoiceUrl}` : ""}\n\nA baixa é automática após a compensação.`));
    }
    if (method === "ip") {
      const r = await ports.infinitepay(cid, rentalId, receiptId);
      return say(done(cfg, `💳 *Pagar ${formatCurrency(i.total)}*\nPix ou cartão em até 12x pela InfinitePay:\n${r.url}\n\nA confirmação é automática.`));
    }
    if (isGateway(method)) {
      const r = await ports.gateway(cid, method, rentalId, receiptId);
      return say(done(cfg, `💳 *Pagar ${formatCurrency(i.total)}*\nPix, cartão em até 12x ou boleto pelo ${GATEWAYS[method].label.replace(/ \(.*\)$/, "")}:\n${r.url}\n\nA confirmação é automática.`));
    }
    const r = await ports.pixManual(cid, rentalId, receiptId);
    keep("proof", { ref });
    say({ text: `📲 *Pix — ${formatCurrency(r.amount)}*\nRecebedor: ${r.name}\nChave: ${r.key}${r.code ? "\n\nOu use o Pix copia e cola abaixo:" : ""}` });
    if (r.code) say({ text: r.code });
    say({ text: "Depois de pagar, *envie aqui a foto ou o PDF do comprovante*. A equipe confere e dá baixa.", buttons: [MENU] });
  };

  /* ---------------- Etapa 2: locação, multas, veículo, ocorrência, documentos, contrato ---------------- */
  const activeRentals = async () => (await ports.rentals(getClientId()!)).filter((r) => r.status === "active" || r.status === "late" || r.status === "pending");

  const pickRental = async (prefix: string, title: string) => {
    const list = await activeRentals();
    if (!list.length) { say(done(cfg, "Você não tem locação em andamento.")); return null; }
    if (list.length === 1) return list[0];
    say({ text: title, list: { button: "Ver locações", rows: list.slice(0, MAX_ROWS).map((r) => ({ id: `${prefix}:${r.id}`, title: (r.vehicle?.plate ?? r.vehicle?.name ?? "Locação").slice(0, 24), description: `${formatDate(r.startDate)} a ${formatDate(r.endDate)}` })) } });
    return null;
  };

  const rentalSummary = async () => {
    const cid = getClientId()!;
    const list = await ports.rentals(cid);
    if (!list.length) return say(done(cfg, "Você ainda não tem locações.", [{ id: "req_new", title: "🆕 Solicitar locação" }]));
    const open = await ports.installments(cid);
    const blocks = list.slice(0, 3).map((r) => {
      const nextInst = open.filter((i) => i.rentalId === r.id).slice(0, 3);
      const fines = r.fines.filter((f) => f.status !== "paid");
      return [
        `🚗 *${r.vehicle?.name ?? "Veículo"}* · ${r.vehicle?.plate ?? "—"}`,
        `Status: ${r.status === "late" ? "em atraso" : r.status === "active" ? "ativa" : r.status === "pending" ? "aguardando início" : "encerrada"} · ${formatDate(r.startDate)} a ${formatDate(r.endDate)}`,
        r.vehicle?.odometer != null ? `KM atual: ${formatNumber(r.vehicle.odometer)}` : "",
        nextInst.length ? `Próximas parcelas: ${nextInst.map((i) => `${formatDate(i.dueDate)} ${formatCurrency(i.total)}`).join(" · ")}` : "Parcelas: nada em aberto ✅",
        r.maintenance.length ? `Manutenções: ${r.maintenance.slice(0, 3).map((m) => `${formatDate(m.date)} ${m.description}`).join("; ")}` : "",
        fines.length ? `⚠️ Multas em aberto: ${fines.map((f) => `${formatDate(f.infractionDate)} ${formatCurrency(f.amount)}`).join(" · ")}` : "",
      ].filter(Boolean).join("\n");
    });
    say(done(cfg, `📋 *Minha locação*\n\n${blocks.join("\n\n")}`, open.length ? [{ id: "c:pay", title: "💰 Pagar" }] : []));
  };

  const finesScreen = async () => {
    const cid = getClientId()!;
    const list: FineView[] = ports.fines
      ? await ports.fines(cid)
      : (await ports.rentals(cid)).flatMap((r) =>
          r.fines.map((f, idx) => ({
            id: `${r.id}-${idx}`,
            noticeNumber: "—",
            infractionDate: f.infractionDate,
            dueDate: f.dueDate,
            description: f.description,
            amount: f.amount,
            status: f.status,
            plate: r.vehicle?.plate,
          })),
        );
    if (!list.length) return say(done(cfg, "✅ *Minhas multas*\n\nNenhuma multa registrada no período das suas locações."));
    const lines = list.slice(0, 10).map((f) =>
      [
        `⚠️ *${formatCurrency(f.amount)}* · ${FINE_LABELS[f.status] ?? f.status}${f.plate ? ` (${f.plate})` : ""}`,
        `${f.description}`,
        `Auto: ${f.noticeNumber} · Infração: ${formatDate(f.infractionDate)} · Vence: ${formatDate(f.dueDate)}`,
        f.driverIdDeadline && f.driverIdDeadline >= cfg.today ? `👤 Indicação de condutor até ${formatDate(f.driverIdDeadline)}` : "",
        f.discountDeadline && f.discountDeadline >= cfg.today ? `🏷️ Desconto disponível até ${formatDate(f.discountDeadline)}` : "",
      ].filter(Boolean).join("\n"),
    );
    say(done(cfg, `⚠️ *Minhas multas* (${list.length})\n\n${lines.join("\n\n")}`, [HUMAN_BTN]));
  };

  const vehicleScreen = async () => {
    const cid = getClientId()!;
    const d = ports.vehicleDetails ? await ports.vehicleDetails(cid) : null;
    if (!d) {
      const r = (await activeRentals())[0];
      if (!r?.vehicle) return say(done(cfg, "Nenhum veículo ativo vinculado no momento."));
      return say(done(cfg, `🔧 *Meu veículo*\n\n*${r.vehicle.name}* · Placa ${r.vehicle.plate}${r.vehicle.odometer != null ? `\nKM atual: ${formatNumber(r.vehicle.odometer)}` : ""}`, [{ id: "c:inspection", title: "📸 Fazer vistoria" }]));
    }
    const specs = [
      `🔧 *${d.name}* · Placa *${d.plate}*`,
      [d.year && `Ano ${d.year}`, d.transmission, d.fuel, d.seats && `${d.seats} lugares`].filter(Boolean).join(" · "),
      [d.kmStart != null && `KM retirada: ${formatNumber(d.kmStart)}`, d.odometer != null && `KM atual: ${formatNumber(d.odometer)}`].filter(Boolean).join(" · "),
    ].filter(Boolean);
    if (d.maintenance.length) {
      specs.push("", "*Manutenções registradas:*", ...d.maintenance.slice(0, 4).map((m) => `• ${formatDate(m.date)} — ${m.description} (${m.status === "done" ? "realizada" : "agendada"})`));
    }
    if (d.inspections.length) {
      specs.push(
        "",
        "*Vistorias enviadas:*",
        ...d.inspections.slice(0, 4).map((i) => `• ${formatDate(i.createdAt.slice(0, 10))} · ${TENANT_INSPECTION_KIND[i.kind] ?? i.kind} · ${formatNumber(i.km)} km — *${TENANT_INSPECTION_STATUS[i.status]?.label ?? i.status}*${i.adminNotes ? ` (${i.adminNotes})` : ""}`),
      );
    }
    say(done(cfg, specs.join("\n"), [{ id: "c:inspection", title: "📸 Nova vistoria" }]));
  };

  const incidentStart = async (rentalId?: string) => {
    const cid = getClientId()!;
    const prev = !rentalId && ports.incidentsList ? await ports.incidentsList(cid) : [];
    const rental = rentalId ? (await activeRentals()).find((r) => r.id === rentalId) : await pickRental("inc_r", "🛠️ Para qual veículo é a ocorrência?");
    if (!rental) return;
    keep("inc_cat", { rentalId: rental.id });
    const historyBlock = prev.length
      ? `\n\n*Suas últimas ocorrências:*\n${prev.slice(0, 3).map((x) => `• ${formatDate(x.createdAt.slice(0, 10))} · ${INCIDENT_CATEGORY[x.category] ?? x.category} — *${INCIDENT_STATUS[x.status]?.label ?? x.status}*${x.adminNotes ? `\n  ↳ Equipe: ${x.adminNotes}` : ""}`).join("\n")}\n`
      : "";
    say({
      text: `🛠️ *Ocorrências* · ${rental.vehicle?.plate ?? ""}${historyBlock}\nPara abrir uma nova ocorrência, escolha o tipo do problema:`,
      list: { button: "Tipo do problema", rows: Object.entries(INCIDENT_CATEGORY).map(([k, v]) => ({ id: `inc_c:${k}`, title: v })) },
    });
  };

  const incidentConfirm = async (d: Record<string, unknown>) => {
    const photos = (d.photos as string[]) ?? [];
    const r = await ports.incident(getClientId()!, String(d.rentalId), String(d.category), String(d.description), photos, String(d.requestId));
    say(done(cfg, `✅ *Ocorrência registrada* (${INCIDENT_CATEGORY[String(d.category)]})${photos.length ? ` com ${photos.length} foto(s)` : ""}.\nA equipe já foi avisada e responde por aqui ou pelo app.${String(d.category) === "acidente" ? "\n\n🚨 Em caso de feridos, ligue 192 (SAMU) ou 193 (Bombeiros)." : ""}`));
    return r;
  };

  const docsStart = async () => {
    const cid = getClientId()!;
    const existing = ports.documentsList ? await ports.documentsList(cid) : [];
    keep("doc_kind");
    const summary = existing.length
      ? `\n\n*Situação atual:*\n${existing.map((d) => `• ${DOCUMENT_KIND[d.kind] ?? d.kind}: *${REVIEW_STATUS[d.status]?.label ?? d.status}*${d.rejectionReason ? ` (${d.rejectionReason})` : ""}`).join("\n")}\n`
      : "";
    say({
      text: `📄 *Meus documentos*${summary}\nQual documento você quer enviar ou atualizar?`,
      list: { button: "Documento", rows: Object.entries(DOCUMENT_KIND).map(([k, v]) => ({ id: `doc_k:${k}`, title: v })) },
    });
  };

  const contract = async () => {
    const cid = getClientId()!;
    const list = (await ports.rentals(cid)).filter((r) => r.contract);
    if (!list.length) return say(done(cfg, "Ainda não há contrato disponível para assinatura.", [HUMAN_BTN]));
    const r = list[0];
    const c = r.contract!;
    const label = c.status === "completed" || c.status === "signed" ? "✅ Assinado" : c.status === "awaiting_signature" || c.status === "partially_signed" || c.status === "sending" || c.status === "pending" ? "⏳ Aguardando sua assinatura" : c.status === "rejected" ? "❌ Recusado" : c.status === "expired" ? "⌛ Expirado" : c.status;
    if (c.processId && (c.status === "completed" || c.status === "awaiting_signature" || c.status === "partially_signed")) {
      const { url } = await ports.contractLink(cid, c.processId);
      return say(done(cfg, `✍️ *Contrato* · ${r.vehicle?.plate ?? ""}\nStatus: ${label}\n\n${c.status === "completed" ? "Baixe o contrato assinado:" : "Assine pelo link oficial (Autentique):"}\n${url}`));
    }
    if (c.selfSignUrl) {
      return say(done(cfg, `✍️ *Contrato* · ${r.vehicle?.plate ?? ""}\nStatus: ${label}\n\nAcesse seu contrato:\n${c.selfSignUrl}`));
    }
    say(done(cfg, `✍️ *Contrato* · ${r.vehicle?.plate ?? ""}\nStatus: ${label}\nSe precisar, fale com a ${cfg.orgName}.`, [HUMAN_BTN]));
  };

  /* ---------------- Etapa 3: reservas, solicitação de nova locação, perfil e vistoria completa ---------------- */
  const fleetList = async (prefix: string, title: string) => {
    const fleet = await ports.fleet();
    if (!fleet.length) return say(done(cfg, "No momento não há carros disponíveis. Tente novamente mais tarde."));
    say({
      text: title,
      list: {
        button: "Ver carros",
        rows: fleet.slice(0, MAX_ROWS).map((v) => ({
          id: `${prefix}:${v.id}`,
          title: v.name.slice(0, 24),
          description: [v.category, v.weeklyRate ? `${formatCurrency(v.weeklyRate)}/semana` : v.dailyRate ? `${formatCurrency(v.dailyRate)}/dia` : ""].filter(Boolean).join(" · ").slice(0, 72),
        })),
      },
    });
  };

  const reserveMenu = async () => {
    const cid = getClientId()!;
    const mine = (await ports.reservations(cid)).filter((r) => r.status === "pending" || r.status === "confirmed");
    const reqs = ports.rentalRequests ? await ports.rentalRequests(cid) : [];
    const extraReq: Opt[] = ports.createRentalRequest ? [{ id: "req_new", title: "🆕 Solicitar locação", description: "Enviar CNH e pedir carro" }] : [];
    const rows: Opt[] = [
      { id: "res_new", title: "➕ Pedir reserva", description: "Escolha carro e datas" },
      ...extraReq,
      ...mine.slice(0, 7).map((r) => ({ id: `res_x:${r.id}`, title: `❌ ${r.vehicleName}`.slice(0, 24), description: `Cancelar ${formatDate(r.startDate)} a ${formatDate(r.endDate)}` })),
    ];
    const reqLines = reqs.length
      ? `\n\n*Solicitações de locação:*\n${reqs.slice(0, 3).map((q) => `• ${q.vehicleName} (${PLAN_LABELS[q.planType] ?? q.planType} · ${formatCurrency(q.rateAmount)}) — *${q.status === "approved" ? "Aprovada ✅" : q.status === "rejected" ? `Recusada (${q.rejectionReason ?? "—"})` : q.status === "correction_requested" ? `Correção solicitada (${q.correctionNotes ?? "—"})` : "Em análise ⏳"}*`).join("\n")}`
      : "";
    say({
      text: `📅 *Reservas${ports.createRentalRequest ? " e Nova Locação" : ""}*${mine.length ? `\nVocê tem ${mine.length} reserva(s) ativa(s):\n${mine.map((r) => `• ${r.vehicleName} · ${formatDate(r.startDate)} a ${formatDate(r.endDate)} · ${r.status === "pending" ? "aguardando confirmação" : "confirmada"}`).join("\n")}` : ""}${reqLines}`,
      list: { button: "Opções", rows },
    });
  };

  const profileScreen = async () => {
    const cid = getClientId()!;
    const p = ports.profile ? await ports.profile(cid) : null;
    const text = p
      ? [
          `👤 *Meu cadastro*`,
          `Nome: *${p.name}*`,
          `CPF: ${p.cpfMasked}`,
          `E-mail: ${p.email ?? "—"}`,
          `Telefone: ${p.phone || "—"}`,
          `CNH: ${p.cnhMasked}${p.cnhCategory ? ` · Cat. ${p.cnhCategory}` : ""}${p.cnhExpiry ? ` · Validade ${formatDate(p.cnhExpiry)}` : ""}`,
        ].join("\n")
      : `👤 *Meu cadastro*\nTitular: *${client?.name ?? "Cliente"}*\nE-mail: ${client?.email ?? "—"}`;
    say({
      text,
      buttons: [
        { id: "c:docs", title: "📄 Enviar documentos" },
        { id: "c:logout", title: "🔒 Encerrar sessão" },
        MENU,
      ],
    });
  };

  const inspectionKinds = () => Object.entries(TENANT_INSPECTION_KIND).filter(([k]) => k !== "periodic" || cfg.periodicCheckin !== false);
  const inspectionStart = async (rentalId?: string) => {
    const rental = rentalId ? (await activeRentals()).find((r) => r.id === rentalId) : await pickRental("insp_r", "📸 Vistoria de qual veículo?");
    if (!rental) return;
    keep("insp_kind", { rentalId: rental.id });
    say({ text: `📸 *Vistoria* · ${rental.vehicle?.plate ?? ""}\nQual o tipo?`, buttons: inspectionKinds().map(([k, v]) => ({ id: `insp_k:${k}`, title: v })) });
  };

  const askPhoto = (d: Record<string, unknown>) => {
    const got = (d.photos as Record<string, string>) ?? {};
    const slot = PHOTO_SLOTS.find((s) => !got[s.key]);
    if (!slot) return null;
    const n = PHOTO_SLOTS.findIndex((s) => s.key === slot.key) + 1;
    keep("insp_photo", d);
    say({ text: `📸 Foto ${n} de ${PHOTO_SLOTS.length}: *${slot.label}*\nEnvie a foto agora (com boa luz, o carro inteiro no enquadramento).`, buttons: [{ id: "insp_app", title: "📱 Fazer no App" }, MENU] });
    return slot.key;
  };

  const inspectionUrl = (kind: unknown) => {
    const u = new URL(cfg.appUrl);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}/vistoria`;
    u.searchParams.set("kind", String(kind));
    return u.toString();
  };

  const issueOtpFor = async (target: ClientRef, resume: string) => {
    const email = normalizeEmail(target.email);
    if (!email || !ports.sendEmailOtp) {
      say({ text: "⚠️ Envio de código por e-mail indisponível no momento. Fale com um atendente.", buttons: [HUMAN_BTN, MENU] });
      return;
    }
    const { hash, expiresAt } = await ports.sendEmailOtp(target.id, email);
    client = target;
    next.clientId = target.id;
    keep("auth_otp", { resume, otpClientId: target.id, otpEmail: email, otpHash: hash, otpExpiresAt: expiresAt, otpSentAt: Date.now() });
    say({
      text: `📧 Enviamos um código de *6 dígitos* para *${maskEmail(email)}* (válido por 10 minutos).\n\nDigite o código recebido para liberar o acesso exclusivo aos seus dados:`,
      buttons: [{ id: "auth_resend", title: "🔄 Reenviar código" }, { id: "auth_change", title: "✉️ Trocar e-mail" }, HUMAN_BTN],
    });
  };

  const route = async (id: string): Promise<void> => {
    const i = id.indexOf(":");
    const [cmd, arg] = i < 0 ? [id, ""] : [id.slice(0, i), id.slice(i + 1)];
    if (cmd === "menu") return menu();
    if (cmd === APP_ID) return say(done(cfg, `Baixe e use o *App Oficial da ${cfg.orgName}*: lá você acompanha sua locação, paga, envia documentos e faz a vistoria.`));
    if (cmd === "auth_change") {
      const resume = String(session.data.resume ?? "menu");
      keep("auth_email", { resume });
      return say({ text: "🔐 Digite o seu *e-mail cadastrado* para receber o código de verificação:", buttons: [HUMAN_BTN, MENU] });
    }
    if (cmd === "auth_resend") {
      const targetId = String(session.data.otpClientId ?? getClientId() ?? "");
      const target = candidates.find((c) => c.id === targetId);
      const resume = String(session.data.resume ?? "menu");
      if (!target) return void requireVerified(resume);
      if (Date.now() - Number(session.data.otpSentAt ?? 0) < OTP_COOLDOWN_MS) {
        keep("auth_otp", session.data);
        return say({ text: "⏳ Aguarde alguns segundos antes de reenviar, ou digite o código de 6 dígitos já enviado:", buttons: [{ id: "auth_resend", title: "🔄 Reenviar código" }, { id: "auth_change", title: "✉️ Trocar e-mail" }, HUMAN_BTN] });
      }
      return issueOtpFor(target, resume);
    }
    if (cmd === "v") {
      if (arg === "fleet") return fleetList("lead_v", "🚗 *Carros disponíveis*\nToque em um veículo para registrar seu interesse:");
      if (arg === "rent") return fleetList("lead_v", "📅 *Quero alugar*\nQual carro te interessa?");
      return visitorMenu();
    }
    if (cmd === "lead_v") {
      keep("lead_start", { vehicleId: arg });
      return say({ text: "📅 A partir de quando você precisa do carro?\nDigite a data (ex.: *25/12*) ou toque em *Ainda não sei*.", buttons: [{ id: "lead_d:skip", title: "Ainda não sei" }, MENU] });
    }
    if (cmd === "lead_d") { keep("lead_name", { ...session.data, startDate: null, endDate: null }); return say({ text: "Qual é o seu *nome*?" }); }

    // Daqui em diante: só número cadastrado na locadora.
    if (!candidates.length) return visitorMenu();

    // Com `emailOtp` ativo, TODA ação do cliente exige confirmação por número + e-mail + token enviado.
    if (cfg.emailOtp && !requireVerified(id)) return;

    const cid = getClientId();
    if (!cid) return visitorMenu();

    if (cmd === "c") {
      if (arg === "logout") {
        await ports.revokeAuth?.(cid);
        next = { step: "menu", data: {}, clientId: cid, verified: false, locked: false };
        return say({ text: "🔒 *Sessão encerrada com segurança.*\nPara consultar seus dados novamente, basta escolher uma opção e validar seu código por e-mail.", buttons: [MENU, HUMAN_BTN] });
      }
      if (arg === "pay") return installmentList();
      if (!requireVerified(`c:${arg}`)) return;
      if (arg === "history") return paymentHistory();
      if (arg === "fines") return finesScreen();
      if (arg === "vehicle") return vehicleScreen();
      if (arg === "rental") return rentalSummary();
      if (arg === "incident") return incidentStart();
      if (arg === "docs") return docsStart();
      if (arg === "contract") return contract();
      if (arg === "reserve") return reserveMenu();
      if (arg === "inspection") return inspectionStart();
      if (arg === "profile") return profileScreen();
      return menu();
    }
    if (cmd === "pay") return methodChoice(arg);
    if (cmd === "m") {
      const j = arg.indexOf(":");
      return pay(arg.slice(0, j), arg.slice(j + 1));
    }
    if (!requireVerified(id)) return;
    if (cmd === "inc_r") return incidentStart(arg);
    if (cmd === "inc_c") {
      if (!(arg in INCIDENT_CATEGORY) || !session.data.rentalId) return incidentStart();
      keep("inc_desc", { rentalId: session.data.rentalId, category: arg });
      return say({ text: `✍️ Descreva o problema (${INCIDENT_CATEGORY[arg]}), com pelo menos 10 letras.\nEx.: *pneu dianteiro furou na Av. Brasil*`, buttons: [MENU] });
    }
    if (cmd === "inc_ok") {
      if (session.step !== "inc_photos") return menu();
      await incidentConfirm(session.data);
      return;
    }
    if (cmd === "doc_k") {
      if (!(arg in DOCUMENT_KIND)) return docsStart();
      keep("doc_file", { kind: arg });
      return say({ text: `📎 Envie agora a *foto ou o PDF* de: *${DOCUMENT_KIND[arg]}*\n(legível, sem cortes, até 7 MB)`, buttons: [MENU] });
    }
    if (cmd === "res_new") return fleetList("res_v", "📅 *Pedir reserva*\nEscolha o carro:");
    if (cmd === "res_v") {
      keep("res_start", { vehicleId: arg });
      return say({ text: "📅 Data de *retirada*? (ex.: *25/12*)", buttons: [MENU] });
    }
    if (cmd === "res_x") {
      await ports.cancelReservation(cid, arg);
      return say(done(cfg, "✅ Reserva cancelada."));
    }
    // Solicitar nova locação completa pelo WhatsApp (mesmo fluxo de /solicitar do App).
    if (cmd === "req_new") {
      if (!ports.createRentalRequest) return fleetList("res_v", "📅 *Pedir reserva*\nEscolha o carro:");
      return fleetList("req_v", "🆕 *Solicitar nova locação*\nEscolha o veículo desejado:");
    }
    if (cmd === "req_v") {
      keep("req_plan", { vehicleId: arg });
      return say({
        text: "📋 Qual *plano de locação* você prefere?",
        buttons: [
          { id: "req_p:weekly", title: "📅 Semanal" },
          { id: "req_p:monthly", title: "🗓️ Mensal" },
          { id: "req_p:daily", title: "📆 Diário" },
        ],
      });
    }
    if (cmd === "req_p") {
      if (!session.data.vehicleId || !["daily", "weekly", "monthly", "annual"].includes(arg)) return route("req_new");
      keep("req_start", { ...session.data, planType: arg });
      return say({ text: "📅 Digite a data de *retirada* (ex.: *25/12*):", buttons: [MENU] });
    }
    if (cmd === "req_cat") {
      if (!session.data.cnhNumber || !["A", "B", "AB", "C", "D", "E"].includes(arg)) return menu();
      keep("req_cnh_exp", { ...session.data, cnhCategory: arg });
      return say({ text: "📅 Digite a *validade da sua CNH* (ex.: *15/08/2028*):", buttons: [MENU] });
    }
    if (cmd === "insp_r") return inspectionStart(arg);
    if (cmd === "insp_k") {
      if (!inspectionKinds().some(([k]) => k === arg) || !session.data.rentalId) return inspectionStart();
      const d = { rentalId: session.data.rentalId, kind: arg, requestId: newReq(`wa-${arg}`), photos: {} };
      say({ text: `📸 Vou pedir ${PHOTO_SLOTS.length} fotos, uma de cada vez.` });
      askPhoto(d);
      return;
    }
    if (cmd === "insp_f") {
      const f = FUEL_BTNS.find((b) => b.key === arg);
      if (!f || !session.data.rentalId || session.data.km == null) return menu();
      keep("insp_notes", { ...session.data, fuel: f.key });
      return say({
        text: "📝 Há alguma *avaria ou observação* para registrar? Toque em *Sem avarias* para concluir agora ou escreva a observação:",
        buttons: [{ id: "insp_done:ok", title: "✅ Sem avarias" }, { id: "insp_app", title: "📱 Assinar no App" }, MENU],
      });
    }
    if (cmd === "insp_done") {
      const d = session.data;
      if (!ports.submitInspection || !d.rentalId || d.km == null || !d.fuel) return menu();
      await ports.submitInspection(cid, {
        rentalId: String(d.rentalId),
        kind: String(d.kind),
        km: Number(d.km),
        fuel: String(d.fuel),
        notes: null,
        photos: (d.photos as Record<string, string>) ?? {},
        requestId: String(d.requestId),
      });
      return say(done(cfg, `✅ *Vistoria enviada com sucesso!*\nKM: ${formatNumber(Number(d.km))} · Combustível: ${FUEL_LABEL[d.fuel as keyof typeof FUEL_LABEL] ?? d.fuel}\nA equipe da ${cfg.orgName} já recebeu todas as 9 fotos para conferência.`));
    }
    if (cmd === "insp_app") {
      const d = session.data;
      if (Object.keys((d.photos as Record<string, string>) ?? {}).length) return say(done(cfg, "📱 Suas fotos já estão salvas. Abra a vistoria no App para revisar e assinar.", [], inspectionUrl(d.kind)));
      return say(done(cfg, "📱 Faça a vistoria pelo App Oficial (fotos, checklist e assinatura).", [], d.kind ? inspectionUrl(d.kind) : cfg.appUrl));
    }
    return menu();
  };

  // Texto/mídia dentro de uma etapa guiada.
  const stepInput = async (): Promise<boolean> => {
    const d = session.data;
    const text = ev.kind === "text" ? ev.text : "";
    if (session.step === "lead_start" && ev.kind === "text") {
      const start = parseDate(text, cfg.today);
      if (!start || start < cfg.today) { keep(session.step, d); say({ text: "Data inválida. Digite, por exemplo, *25/12*.", buttons: [{ id: "lead_d:skip", title: "Ainda não sei" }, MENU] }); return true; }
      keep("lead_end", { ...d, startDate: start });
      say({ text: `E a *devolução*? (ex.: ${formatDate(addDays(start, 7)).slice(0, 5)})`, buttons: [MENU] });
      return true;
    }
    if (session.step === "lead_end" && ev.kind === "text") {
      const end = parseDate(text, cfg.today);
      if (!end || end < String(d.startDate)) { keep(session.step, d); say({ text: "A devolução precisa ser depois da retirada. Digite a data (ex.: *30/12*).", buttons: [MENU] }); return true; }
      keep("lead_name", { ...d, endDate: end });
      say({ text: "Qual é o seu *nome*?" });
      return true;
    }
    if (session.step === "lead_name" && ev.kind === "text") {
      const name = text.replace(/\s+/g, " ").trim();
      if (name.length < 2 || name.length > 80 || /\d{3,}/.test(name)) { keep(session.step, d); say({ text: "Digite só o seu nome." }); return true; }
      await ports.lead(name, (d.vehicleId as string) ?? null, (d.startDate as string) ?? null, (d.endDate as string) ?? null);
      say(done(cfg, `✅ Obrigado, ${firstName(name)}! A ${cfg.orgName} recebeu seu interesse e vai falar com você.\n\nPara agilizar, crie sua conta no App Oficial e envie CNH, comprovante de endereço e selfie: assim a locação é aprovada mais rápido.`));
      return true;
    }
    const cid = getClientId();
    if (!cid) return false;
    if (session.step === "inc_desc" && ev.kind === "text") {
      if (text.trim().length < 10) { keep(session.step, d); say({ text: "Descreva com pelo menos 10 letras, por favor.", buttons: [MENU] }); return true; }
      keep("inc_photos", { ...d, description: text.trim().slice(0, 2000), photos: [], requestId: newReq() });
      say({ text: `📷 Se puder, envie até ${MAX_INCIDENT_PHOTOS} fotos do problema. Quando terminar, toque em *Registrar*.`, buttons: [{ id: "inc_ok", title: "✅ Registrar" }, MENU] });
      return true;
    }
    if (session.step === "inc_photos" && ev.kind === "text" && /^(registrar|pular|pronto|ok|enviar)$/i.test(text.trim())) {
      await incidentConfirm(d);
      return true;
    }
    if (session.step === "inc_photos" && (ev.kind === "image" || ev.kind === "document")) {
      const photos = (d.photos as string[]) ?? [];
      if (!media || ev.kind === "document") { keep(session.step, d); say({ text: "Envie uma *foto* (JPG/PNG).", buttons: [{ id: "inc_ok", title: "✅ Registrar" }, MENU] }); return true; }
      if (photos.length >= MAX_INCIDENT_PHOTOS) { keep(session.step, d); say({ text: `Já recebi ${MAX_INCIDENT_PHOTOS} fotos. Toque em *Registrar*.`, buttons: [{ id: "inc_ok", title: "✅ Registrar" }, MENU] }); return true; }
      const path = await ports.upload(cid, "ocorrencias", media);
      keep(session.step, { ...d, photos: [...photos, path] });
      say({ text: `📷 Foto ${photos.length + 1} recebida. Envie outra ou toque em *Registrar*.`, buttons: [{ id: "inc_ok", title: "✅ Registrar" }, MENU] });
      return true;
    }
    if (session.step === "doc_file" && (ev.kind === "image" || ev.kind === "document")) {
      if (!media) { keep(session.step, d); say({ text: "Não consegui ler o arquivo. Envie uma foto (JPG/PNG) ou PDF de até 7 MB.", buttons: [MENU] }); return true; }
      const path = await ports.upload(cid, "documentos", media);
      await ports.document(cid, String(d.kind), path);
      say(done(cfg, `✅ *${DOCUMENT_KIND[String(d.kind)]}* recebido. Está em análise pela equipe; você recebe o resultado por aqui e pelo app.`, [{ id: "c:docs", title: "📄 Outro documento" }]));
      return true;
    }
    if (session.step === "res_start" && ev.kind === "text") {
      const start = parseDate(text, cfg.today);
      if (!start || start < cfg.today) { keep(session.step, d); say({ text: "Data inválida. Digite a retirada, ex.: *25/12*.", buttons: [MENU] }); return true; }
      keep("res_end", { ...d, startDate: start });
      say({ text: "Data de *devolução*? (ex.: *30/12*)", buttons: [MENU] });
      return true;
    }
    if (session.step === "res_end" && ev.kind === "text") {
      const end = parseDate(text, cfg.today);
      if (!end || end < String(d.startDate)) { keep(session.step, d); say({ text: "A devolução precisa ser depois da retirada. Digite a data.", buttons: [MENU] }); return true; }
      const r = await ports.reserve(cid, String(d.vehicleId), String(d.startDate), end);
      say(done(cfg, `✅ *Pedido de reserva enviado*\n${r.vehicleName} · ${formatDate(String(d.startDate))} a ${formatDate(end)}\nA ${cfg.orgName} confirma e você recebe o aviso.`));
      return true;
    }
    // Fluxo de solicitação de nova locação (auto-onboarding com CNH + 4 fotos).
    if (session.step === "req_start" && ev.kind === "text") {
      const start = parseDate(text, cfg.today);
      if (!start || start < cfg.today || start > addDays(cfg.today, 90)) { keep(session.step, d); say({ text: "Data inválida (até 90 dias à frente). Digite, ex.: *25/12*.", buttons: [MENU] }); return true; }
      keep("req_end", { ...d, startDate: start });
      say({ text: "📅 Digite a data de *devolução* (posterior à retirada, ex.: *01/02/2027*):", buttons: [MENU] });
      return true;
    }
    if (session.step === "req_end" && ev.kind === "text") {
      const end = parseDate(text, cfg.today);
      if (!end || end <= String(d.startDate)) { keep(session.step, d); say({ text: "A devolução precisa ser posterior à retirada. Digite a data:", buttons: [MENU] }); return true; }
      keep("req_cnh_num", { ...d, endDate: end });
      say({ text: "🪪 Digite o *número de registro da sua CNH*:", buttons: [MENU] });
      return true;
    }
    if (session.step === "req_cnh_num" && ev.kind === "text") {
      const num = text.replace(/\s+/g, "").slice(0, 30);
      if (num.length < 5) { keep(session.step, d); say({ text: "Informe o número válido da CNH:", buttons: [MENU] }); return true; }
      keep("req_cnh_cat", { ...d, cnhNumber: num });
      say({ text: "🪪 Qual a *categoria* da sua CNH?", buttons: [{ id: "req_cat:B", title: "Categoria B" }, { id: "req_cat:AB", title: "Categoria AB" }, { id: "req_cat:D", title: "Categoria D" }] });
      return true;
    }
    if (session.step === "req_cnh_exp" && ev.kind === "text") {
      const exp = parseDate(text, cfg.today);
      if (!exp || exp < cfg.today) { keep(session.step, d); say({ text: "CNH vencida ou data inválida. Digite a validade (ex.: *15/08/2028*):", buttons: [MENU] }); return true; }
      keep("req_doc_front", { ...d, cnhExpiry: exp });
      say({ text: "📸 Foto 1 de 4: envie a foto ou PDF da *CNH (frente)*:", buttons: [MENU] });
      return true;
    }
    if (session.step === "req_doc_front" && (ev.kind === "image" || ev.kind === "document") && media) {
      const path = await ports.upload(cid, "documentos", media);
      keep("req_doc_back", { ...d, cnhFrontPath: path });
      say({ text: "📸 Foto 2 de 4: envie a *CNH (verso)*:", buttons: [MENU] });
      return true;
    }
    if (session.step === "req_doc_back" && (ev.kind === "image" || ev.kind === "document") && media) {
      const path = await ports.upload(cid, "documentos", media);
      keep("req_doc_addr", { ...d, cnhBackPath: path });
      say({ text: "📸 Foto 3 de 4: envie o *Comprovante de endereço*:", buttons: [MENU] });
      return true;
    }
    if (session.step === "req_doc_addr" && (ev.kind === "image" || ev.kind === "document") && media) {
      const path = await ports.upload(cid, "documentos", media);
      keep("req_doc_selfie", { ...d, addressProofPath: path });
      say({ text: "🤳 Foto 4 de 4: envie uma *Selfie segurando a CNH*:", buttons: [MENU] });
      return true;
    }
    if (session.step === "req_doc_selfie" && (ev.kind === "image" || ev.kind === "document") && media && ports.createRentalRequest) {
      const selfiePath = await ports.upload(cid, "documentos", media);
      const created = await ports.createRentalRequest(cid, {
        vehicleId: String(d.vehicleId),
        planType: String(d.planType),
        startDate: String(d.startDate),
        endDate: String(d.endDate),
        cnhNumber: String(d.cnhNumber),
        cnhCategory: String(d.cnhCategory),
        cnhExpiry: String(d.cnhExpiry),
        cnhFrontPath: String(d.cnhFrontPath),
        cnhBackPath: String(d.cnhBackPath),
        addressProofPath: String(d.addressProofPath),
        selfiePath,
      });
      say(done(cfg, `✅ *Solicitação de locação enviada!*\nVeículo: *${created.vehicleName}* · Plano ${PLAN_LABELS[String(d.planType)] ?? d.planType} (${formatCurrency(created.rateAmount)})\nPeríodo: ${formatDate(String(d.startDate))} a ${formatDate(String(d.endDate))}\nA ${cfg.orgName} vai analisar seus documentos e avisar por aqui.`));
      return true;
    }
    // Vistoria: 9 fotos → se `submitInspection` disponível, conclui direto no WhatsApp (KM + combustível + avarias); senão orienta ao App.
    if (session.step === "insp_photo" && (ev.kind === "image" || ev.kind === "document")) {
      const photos = (d.photos as Record<string, string>) ?? {};
      const slot = PHOTO_SLOTS.find((s) => !photos[s.key]);
      if (!slot) return false;
      if (!media || ev.kind === "document") { keep(session.step, d); say({ text: `Envie uma *foto* (JPG/PNG) de: *${slot.label}*.`, buttons: [{ id: "insp_app", title: "📱 Fazer no App" }, MENU] }); return true; }
      const path = await ports.upload(cid, "vistorias", media, `${String(d.rentalId)}/app/${String(d.requestId)}/${slot.key}_${PHOTO_SLOTS.indexOf(slot)}`);
      const nd = { ...d, photos: { ...photos, [slot.key]: path } };
      if (askPhoto(nd)) return true;
      if (ports.submitInspection) {
        keep("insp_km", nd);
        say({
          text: `✅ *Todas as ${PHOTO_SLOTS.length} fotos recebidas!*\nPara concluir sua vistoria aqui mesmo no WhatsApp, digite a *quilometragem atual (KM)* mostrada no painel (ou finalize no App: ${inspectionUrl(d.kind)}):`,
          buttons: [{ id: "insp_app", title: "📱 Finalizar no App" }, MENU],
        });
        return true;
      }
      say(done(cfg, `✅ *Todas as ${PHOTO_SLOTS.length} fotos recebidas!*\nAgora abra a vistoria no App: as fotos já estarão lá. Só confira a quilometragem, o combustível, o checklist e *assine na tela* para concluir.`, [], inspectionUrl(d.kind)));
      return true;
    }
    if (session.step === "insp_km" && ev.kind === "text") {
      const km = Number(text.replace(/\D/g, ""));
      if (!Number.isInteger(km) || km <= 0 || km >= 5_000_000) {
        keep(session.step, d);
        say({ text: "Informe uma quilometragem válida (apenas números, ex.: *45230*):", buttons: [{ id: "insp_app", title: "📱 Finalizar no App" }, MENU] });
        return true;
      }
      keep("insp_fuel", { ...d, km });
      say({ text: `⛽ KM *${formatNumber(km)}* registrado. Qual o *nível de combustível*?`, list: { button: "Combustível", rows: FUEL_BTNS.map((b) => ({ id: b.id, title: b.title })) } });
      return true;
    }
    if (session.step === "insp_notes" && ev.kind === "text" && ports.submitInspection) {
      const notes = text.trim().slice(0, 1000);
      await ports.submitInspection(cid, {
        rentalId: String(d.rentalId),
        kind: String(d.kind),
        km: Number(d.km),
        fuel: String(d.fuel),
        notes: notes || null,
        photos: (d.photos as Record<string, string>) ?? {},
        requestId: String(d.requestId),
      });
      say(done(cfg, `✅ *Vistoria enviada com sucesso!*\nKM: ${formatNumber(Number(d.km))} · Combustível: ${FUEL_LABEL[String(d.fuel) as keyof typeof FUEL_LABEL] ?? d.fuel}\nObservação: ${notes}\nA equipe já foi notificada.`));
      return true;
    }
    return false;
  };

  try {
    // Etapa 1 de 2FA (confirmação do e-mail cadastrado + envio do token).
    if (session.step === "auth_email" && ev.kind === "text" && !isMenuCommand(ev.text)) {
      const resume = String(session.data.resume ?? "menu");
      const matched = pickByEmail(ev.text, candidates);
      if (!matched) {
        const probeId = getClientId() ?? candidates[0]?.id;
        const r = probeId ? await ports.pin(probeId, false) : "wrong";
        if (r === "locked") {
          say(done(cfg, "🔒 Muitas tentativas incorretas. Por segurança, aguarde 30 minutos ou fale com um atendente.", [HUMAN_BTN]));
        } else {
          keep("auth_email", { resume });
          say({ text: "❌ Este e-mail não corresponde ao cadastro deste número de WhatsApp.\nConfira e digite o *e-mail cadastrado*, ou fale com um atendente:", buttons: [HUMAN_BTN, MENU] });
        }
      } else {
        await issueOtpFor(matched, resume);
      }
    }
    // Etapa 2 de 2FA (validação do token de 6 dígitos enviado por e-mail).
    else if (session.step === "auth_otp" && ev.kind === "text" && !isMenuCommand(ev.text)) {
      const otpClientId = String(session.data.otpClientId ?? getClientId() ?? "");
      const target = candidates.find((c) => c.id === otpClientId);
      const resume = String(session.data.resume ?? "menu");
      if (!target) {
        visitorMenu();
      } else {
        const check = verifyOtp(ev.text, String(session.data.otpHash ?? ""), `client:${target.id}`, Number(session.data.otpExpiresAt ?? 0));
        if (check === "expired") {
          keep("auth_otp", session.data);
          say({ text: "⌛ Este código expirou. Toque em *Reenviar código* para receber um novo no seu e-mail.", buttons: [{ id: "auth_resend", title: "🔄 Reenviar código" }, { id: "auth_change", title: "✉️ Trocar e-mail" }, HUMAN_BTN] });
        } else {
          const r = await ports.pin(target.id, check === "ok");
          if (r === "verified" && check === "ok") {
            client = target;
            next.clientId = target.id;
            next.verified = true;
            say({ text: "✅ *Identidade confirmada por número e e-mail!* Acesso exclusivo aos seus dados liberado por 24 horas." });
            await route(resume);
          } else if (r === "locked") {
            say(done(cfg, "🔒 Muitas tentativas incorretas. Por segurança, aguarde 30 minutos ou fale com um atendente.", [HUMAN_BTN]));
          } else {
            keep("auth_otp", session.data);
            say({ text: "❌ Código inválido. Digite os *6 dígitos* enviados ao seu e-mail:", buttons: [{ id: "auth_resend", title: "🔄 Reenviar código" }, { id: "auth_change", title: "✉️ Trocar e-mail" }, HUMAN_BTN] });
          }
        }
      }
    } else if (session.step === "disambiguate" && ev.kind === "text" && !isMenuCommand(ev.text)) {
      const picked = pickByCpf(ev.text, candidates);
      if (!picked) { keep("disambiguate"); say({ text: "CPF não encontrado entre os cadastros deste número. Digite o CPF completo (11 números)." }); }
      else { client = picked; next.clientId = picked.id; clientMenu(); }
    } else if (session.step === "pin" && ev.kind === "text" && !isMenuCommand(ev.text) && getClientId()) {
      const cid = getClientId()!;
      const r = await ports.pin(cid, pinMatches(ev.text, client?.cpf));
      if (r === "verified") { next.verified = true; say({ text: "✅ Identidade confirmada por 24 horas." }); await route(String(session.data.resume ?? "menu")); }
      else if (r === "locked") say(done(cfg, "🔒 Muitas tentativas incorretas. Por segurança, tente novamente em 30 minutos."));
      else { keep("pin", session.data); say({ text: "❌ Não confere. Digite os *4 primeiros dígitos do seu CPF*.", buttons: [MENU] }); }
    } else if (session.step === "proof" && (ev.kind === "image" || ev.kind === "document") && getClientId()) {
      const [rentalId, receiptId] = String(session.data.ref ?? "").split("|");
      if (!media) say(done(cfg, "Não consegui ler o arquivo. Envie uma foto (JPG/PNG) ou PDF de até 7 MB."));
      else {
        const r = await ports.proof(getClientId()!, rentalId, receiptId, media);
        say(done(cfg, `✅ Comprovante recebido (${formatCurrency(r.amount)}). A equipe vai conferir e você recebe a confirmação.`));
      }
    } else if (ev.kind === "text" && isMenuCommand(ev.text)) menu();
    else if (ev.kind === "action") await route(ev.id);
    else if (await stepInput()) { /* tratado na etapa guiada */ }
    else if (ev.kind === "text") menu();
    else if (session.step === "proof") { keep("proof", session.data); say({ text: "Envie a *foto ou o PDF* do comprovante.", buttons: [MENU] }); }
    else say(done(cfg, "Recebemos seu arquivo, mas ele precisa de uma opção do menu. Escolha abaixo."));
  } catch (e) {
    next = { ...next, step: "menu", data: {} };
    say(done(cfg, `⚠️ ${(e as Error).message || "Não foi possível concluir agora."}`));
  }

  const last = replies.at(-1);
  const opts = last ? (last.sections?.flatMap((s) => s.rows) ?? last.list?.rows ?? last.buttons ?? []).map((o) => o.id) : [];
  next = { ...next, data: { ...next.data, opts } };
  return { replies, session: next };
}
