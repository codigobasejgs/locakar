import {
  CalendarDays,
  CarFront,
  ChartColumn,
  CreditCard,
  FileCheck,
  IdCard,
  KeyRound,
  LayoutDashboard,
  MessagesSquare,
  NotebookPen,
  Receipt,
  Satellite,
  Settings,
  ShieldCheck,
  Smartphone,
  TriangleAlert,
  Users,
  Wallet,
  Wrench,
  HelpCircle,
  BadgeDollarSign,
  type LucideIcon,
} from "lucide-react";
import { ArrowLeftRight, BookCheck, Building2, CalendarClock, Camera, FileDiff, FileUp, Gauge, Gavel, HandCoins, Landmark, ListTodo, LockKeyhole, MessageSquareWarning, Percent, PiggyBank, RadioTower, Repeat, Scale, Signature, Siren, Tags, Warehouse } from "lucide-react";
import { MODULES, type ModuleKey } from "@/lib/modules";
import { ROUTES } from "@/lib/constants";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  description: string;
}

export const TENANT_APP_NAV: NavItem = { href: ROUTES.incidents, label: "App do locatário", icon: Smartphone, description: "Ocorrências e documentos enviados pelo app" };

export const ADMIN_NAV: NavItem[] = [
  { href: ROUTES.admin, label: "Dashboard", icon: LayoutDashboard, description: "Visão geral da operação" },
  { href: ROUTES.clients, label: "Clientes", icon: Users, description: "Locatários cadastrados" },
  { href: ROUTES.vehicles, label: "Veículos", icon: CarFront, description: "Cadastro e documentação da frota" },
  { href: ROUTES.rentals, label: "Locações", icon: KeyRound, description: "Contratos, recebimentos e quilometragem" },
  { href: ROUTES.payments, label: "Pagamentos", icon: CreditCard, description: "Cobranças e recebimentos das locações" },
  { href: ROUTES.expenses, label: "Despesas", icon: Receipt, description: "Despesas recorrentes e diversas" },
  { href: ROUTES.maintenance, label: "Manutenções", icon: Wrench, description: "Manutenções da frota" },
  { href: ROUTES.fines, label: "Multas", icon: TriangleAlert, description: "Autuações, prazos e pagamentos" },
  { href: ROUTES.drivers, label: "Principal condutor", icon: IdCard, description: "Indicação do condutor por veículo e pendências" },
  { href: ROUTES.notes, label: "Anotações", icon: NotebookPen, description: "Registro de ocorrências" },
  { href: ROUTES.conversations, label: "Conversas", icon: MessagesSquare, description: "WhatsApp dos clientes, atendimento e leads" },
  { href: ROUTES.requests, label: "Solicitações", icon: FileCheck, description: "Novos pedidos de locação pelo app" },
  { href: ROUTES.reservations, label: "Reservas", icon: CalendarDays, description: "Agenda de reservas da frota" },
  { href: ROUTES.reports, label: "Relatórios", icon: ChartColumn, description: "Relatórios por período, veículo e status" },
  { href: ROUTES.finance, label: "Financeiro", icon: Wallet, description: "Receitas, despesas e saldo" },
  { href: ROUTES.monitoring, label: "Rastreamento", icon: Satellite, description: "Posições, sensores e relatórios Selsyn" },
  { href: ROUTES.security, label: "Segurança", icon: ShieldCheck, description: "Antifraude, aparelhos e auditoria do app" },
  { href: ROUTES.subscription, label: "Assinatura", icon: BadgeDollarSign, description: "Plano, pagamento e faturas" },
  { href: ROUTES.settings, label: "Configurações", icon: Settings, description: "Empresa e preferências do painel" },
  { href: ROUTES.help, label: "Ajuda e Treinamento", icon: HelpCircle, description: "Tutoriais, manuais e FAQ" },
];

const MODULE_ICON: Record<ModuleKey, LucideIcon> = {
  importer: FileUp, quotes: Tags, scheduling: CalendarClock, swaps: ArrowLeftRight, corporate: Building2, team_inbox: ListTodo, predictive_maintenance: Gauge, guided_inspection: Camera,
  deposits: PiggyBank, reconciliation: Scale, auto_pix: Repeat, margins: Percent, closing: BookCheck, owners: HandCoins, legal_cases: Gavel, disputes: MessageSquareWarning,
  fine_protocol: Siren, clause_review: FileDiff, external_signature: Signature, privacy: LockKeyhole, branches: Warehouse, telemetry_exceptions: RadioTower, public_sources: Landmark,
};
/** Telas dos módulos: aparecem no menu só quando ligados para a locadora e permitidos ao perfil. */
export const MODULE_NAV = MODULES.map((m) => ({ ...m, icon: MODULE_ICON[m.key] }));

export function findNavItem(pathname: string) {
  return (
    [...ADMIN_NAV, TENANT_APP_NAV, ...MODULE_NAV].sort((a, b) => b.href.length - a.href.length).find((item) => pathname.startsWith(item.href)) ??
    ADMIN_NAV[0]
  );
}
