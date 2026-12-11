/**
 * Motor Whaileys desligado em 11/12/2026: o WhatsApp do sistema passou a ser só a Evolution API v2
 * (/api/webhooks/evolution). Esta rota não lê o corpo, não acessa o banco e não chama nenhum provedor.
 * 410 (e não 5xx) para o motor antigo parar de reentregar eventos.
 */
export const dynamic = "force-dynamic";

const gone = () => Response.json({ error: "gone", message: "Integração Whaileys desligada. O WhatsApp do sistema usa a Evolution API v2: /api/webhooks/evolution." }, { status: 410 });

export const POST = gone;
export const GET = gone;
