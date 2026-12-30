/**
 * Módulos opcionais. DESLIGADOS por padrão para toda locadora: só valem com linha ligada em `org_modules`,
 * gravada pela equipe da plataforma (Super Admin). Não dependem de `planHasFeature`, que é permissivo com planos antigos.
 * A lista precisa bater com o check de org_modules (scripts/check-modules.ts confere).
 */
import type { Permission } from "./permissions";

export type ModuleKey =
  | "importer" | "quotes" | "scheduling" | "corporate" | "swaps" | "deposits" | "reconciliation" | "auto_pix" | "team_inbox"
  | "predictive_maintenance" | "guided_inspection" | "margins" | "legal_cases" | "clause_review" | "external_signature"
  | "fine_protocol" | "disputes" | "privacy" | "telemetry_exceptions" | "branches" | "owners" | "closing" | "public_sources";

export type ModuleGroup = "Vendas" | "Operação" | "Financeiro" | "Jurídico" | "Expansão";

export interface ModuleDef {
  key: ModuleKey;
  /** Item da proposta aprovada. */
  item: string;
  group: ModuleGroup;
  label: string;
  description: string;
  href: string;
  /** Perfil mínimo para ver a tela (as ações têm o próprio perfil, conferido no banco). */
  view: Permission;
  /** Funciona melhor com estes também ligados. */
  works?: ModuleKey[];
  /** Integração externa ainda não homologada: o módulo só cuida do controle interno. */
  external?: string;
}

export const MODULES: ModuleDef[] = [
  { key: "importer", item: "07", group: "Vendas", label: "Importar planilhas", description: "Traga frota, clientes, contratos e saldos de outro sistema, com conferência antes de gravar e desfazer por lote.", href: "/admin/importar", view: "settings" },
  { key: "quotes", item: "08", group: "Vendas", label: "Cotações", description: "Pedidos do site e propostas com preço, validade, sinal e reserva.", href: "/admin/cotacoes", view: "operate", works: ["scheduling", "branches"] },
  { key: "scheduling", item: "09", group: "Operação", label: "Agenda por horário", description: "Frota por hora, com preparo, oficina e transferências. Dois clientes não ficam com o mesmo carro.", href: "/admin/agenda", view: "read" },
  { key: "swaps", item: "11", group: "Operação", label: "Trocas e extensões", description: "Atrasos que afetam a próxima reserva, troca de veículo e extensão com aceite do locatário.", href: "/admin/trocas", view: "operate", works: ["scheduling"] },
  { key: "corporate", item: "10", group: "Vendas", label: "Empresas e condutores", description: "Empresa pagadora, responsáveis, centros de custo e condutores autorizados por período.", href: "/admin/empresas", view: "operate" },
  { key: "team_inbox", item: "15", group: "Operação", label: "Tarefas da equipe", description: "Quem faz o quê e até quando. Assumir uma conversa pausa o robô.", href: "/admin/tarefas", view: "read" },
  { key: "predictive_maintenance", item: "16", group: "Operação", label: "Oficina programada", description: "Próxima revisão pelo uso real, leituras de quilometragem conferidas e parada que respeita as reservas.", href: "/admin/oficina", view: "operate", works: ["scheduling"] },
  { key: "guided_inspection", item: "17", group: "Operação", label: "Vistoria comparada", description: "Fotos da entrega e da devolução lado a lado, marcações, orçamento e contestação.", href: "/admin/vistorias", view: "operate", works: ["deposits"] },
  { key: "deposits", item: "12", group: "Financeiro", label: "Cauções", description: "Dinheiro recebido, garantia, retenção com contestação e devolução em um extrato só.", href: "/admin/caucoes", view: "read" },
  { key: "reconciliation", item: "13", group: "Financeiro", label: "Conciliação", description: "Compara o que os provedores e o banco pagaram com as parcelas do sistema.", href: "/admin/conciliacao", view: "finance" },
  { key: "auto_pix", item: "14", group: "Financeiro", label: "Pix Automático", description: "Autorizações do locatário, limites e cancelamento.", href: "/admin/pixautomatico", view: "finance", external: "O envio ao banco está desativado até a homologação da conta no Asaas." },
  { key: "margins", item: "18", group: "Financeiro", label: "Margem e preço mínimo", description: "Dias alugados, parados e margem por veículo, com simulação de desconto.", href: "/admin/margem", view: "finance" },
  { key: "closing", item: "28", group: "Financeiro", label: "Fechamento contábil", description: "Mês fechado, por unidade e centro de custo, em arquivo para o contador.", href: "/admin/fechamento", view: "finance", external: "A emissão de nota fiscal continua desativada." },
  { key: "owners", item: "27", group: "Financeiro", label: "Proprietários e repasses", description: "Percentual por veículo e período, apuração, aprovação e extrato restrito.", href: "/admin/proprietarios", view: "finance", external: "O sistema não faz transferência bancária." },
  { key: "legal_cases", item: "19", group: "Jurídico", label: "Casos", description: "Linha do tempo, provas e acesso do advogado só ao caso dele.", href: "/admin/juridico", view: "read" },
  { key: "disputes", item: "23", group: "Jurídico", label: "Contestações e acordos", description: "Pausa a cobrança do item contestado, memória de cálculo, notificação e acordo.", href: "/admin/contestacoes", view: "operate" },
  { key: "fine_protocol", item: "22", group: "Jurídico", label: "Multas com protocolo", description: "Quem estava com o carro na hora da multa e o andamento com protocolo real.", href: "/admin/autuacoes", view: "operate", works: ["corporate"] },
  { key: "clause_review", item: "20", group: "Jurídico", label: "Cláusulas e aditivos", description: "Versões de cláusula com revisão e aprovação, comparação e aditivos.", href: "/admin/clausulas", view: "operate" },
  { key: "external_signature", item: "21", group: "Jurídico", label: "Assinatura GOV.BR", description: "O titular assina no portal oficial; a locadora confere o PDF antes de concluir.", href: "/admin/assinaturas", view: "operate", external: "Sem integração direta: o portal é aberto pelo próprio titular." },
  { key: "privacy", item: "24", group: "Jurídico", label: "Privacidade", description: "Pedidos do titular, preservação de documentos e simulação de descarte.", href: "/admin/privacidade", view: "settings" },
  { key: "branches", item: "26", group: "Expansão", label: "Unidades e pátios", description: "Lojas com horário e fuso próprios e transferência de veículos.", href: "/admin/unidades", view: "read" },
  { key: "telemetry_exceptions", item: "25", group: "Expansão", label: "Alertas do rastreador", description: "Leitura atrasada, quilometragem divergente e uso fora da locação.", href: "/admin/telemetria", view: "operate", external: "Somente leitura: nenhum comando é enviado ao veículo." },
  { key: "public_sources", item: "30", group: "Expansão", label: "Fontes públicas", description: "Municípios, feriados nacionais e preço médio de combustível, sempre com data e origem.", href: "/admin/fontes", view: "read" },
];

export const moduleOf = (key: ModuleKey) => MODULES.find((m) => m.key === key)!;
export const MODULE_GROUPS: ModuleGroup[] = ["Vendas", "Operação", "Financeiro", "Jurídico", "Expansão"];

export type ModuleState = Partial<Record<ModuleKey, { enabled: boolean; settings: Record<string, unknown> }>>;
/** Sem linha = desligado. Nunca o contrário. */
export const moduleOn = (state: ModuleState | null | undefined, key: ModuleKey) => state?.[key]?.enabled === true;
export const moduleSetting = <T>(state: ModuleState | null | undefined, key: ModuleKey, name: string, fallback: T): T => (state?.[key]?.settings?.[name] as T | undefined) ?? fallback;

export const isModuleKey = (v: unknown): v is ModuleKey => MODULES.some((m) => m.key === v);
