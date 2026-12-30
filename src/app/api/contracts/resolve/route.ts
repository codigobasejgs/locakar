import { DEFAULT_SETTINGS } from "@/lib/constants";
import { mergeSettings } from "@/repositories/types";
import { serviceDb } from "@/lib/server/push";
import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";
import { renderContractContent, resolveContractVariables } from "@/lib/server/contract-resolver";
import { buildContractText } from "@/lib/contract";
import { fromRow } from "@/repositories/mapping";
import type { Client, CompanyProfile, FleetVehicle, Rental } from "@/types";
import { scoped } from "@/lib/server/org-context";
import { fillTemplateDocx } from "@/lib/server/contract-template-file";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Endpoint de resolução e pré-visualização de contrato determinístico.
 * POST { rentalId, templateId?, manualValues? }
 */
export const POST = scoped(async function POST(request: Request) {
  try {
    await requireStaff("read");
    const body = await request.json();
    const { rentalId, templateId, manualValues } = body;
    if (!rentalId) throw new HttpError(400, "Locação não informada.");

    const db = serviceDb();

    // 1. Carrega locação, cliente, veículo e dados da empresa
    const [{ data: rentalRow }, { data: settingsRow }] = await Promise.all([
      db.from("rentals").select("*").eq("id", rentalId).maybeSingle(),
      db.from("settings").select("data").maybeSingle(),
    ]);

    if (!rentalRow) throw new HttpError(404, "Locação não encontrada.");
    const rental = fromRow<Rental>(rentalRow);
    // Configuração salva antes de um campo existir: completa com o padrão em vez de falhar.
    const company: CompanyProfile = mergeSettings(DEFAULT_SETTINGS, settingsRow?.data).company;

    const [{ data: clientRow }, { data: vehicleRow }] = await Promise.all([
      db.from("clients").select("*").eq("id", rental.clientId).maybeSingle(),
      db.from("vehicles").select("*").eq("id", rental.vehicleId).maybeSingle(),
    ]);

    if (!clientRow || !vehicleRow) throw new HttpError(404, "Cliente ou veículo da locação não encontrado.");
    const client = fromRow<Client>(clientRow);
    const vehicle = fromRow<FleetVehicle>(vehicleRow);

    // 2. Busca o template configurado para o tipo de contrato ou selecionado manualmente
    let templateQuery = db.from("contract_templates").select("*");
    if (templateId) {
      templateQuery = templateQuery.eq("id", templateId);
    } else {
      templateQuery = templateQuery
        .or(`rental_type.eq.${rental.contractType},rental_type.eq.Todos`)
        .eq("status", "configured")
        .order("is_default", { ascending: false })
        .limit(1);
    }

    const { data: template } = await templateQuery.maybeSingle();

    // 3. Locadora que anexou modelo próprio nunca recebe o texto padrão do sistema por engano.
    if (!template || !template.mapping || !template.mapping.length) {
      const { count } = await db.from("contract_templates").select("id", { count: "exact", head: true });
      if (count) throw new HttpError(422, `Nenhum modelo de contrato aprovado para locação "${rental.contractType}". Em Configurações → Modelos de contrato, analise e aprove o modelo anexado (tipo "${rental.contractType}" ou "Todos").`);
      // Sem nenhum modelo anexado: modelo padrão LOCAKAR.
      const defaultText = buildContractText({
        rental,
        client,
        vehicle,
        company,
        issuedAt: new Date(),
      });
      return Response.json({
        hasTemplate: false,
        content: defaultText,
        missingRequired: [],
        snapshot: {},
      });
    }

    // 4. Resolve as variáveis usando o mapping aprovado
    const { snapshot, missingRequired, missingManual } = resolveContractVariables({
      rental,
      client,
      vehicle,
      company,
      manualValues,
      mappings: template.mapping,
    });

    const base = { hasTemplate: true, templateId: template.id, templateName: template.name, templateVersion: template.current_version, snapshot, manualFields: template.manual_fields ?? [] };
    if (missingRequired.length) return Response.json({ ...base, content: "", missingRequired, missingManual });

    // Modelo da locadora em Word: o próprio arquivo é preenchido. O texto salvo no contrato é o do DOCX preenchido.
    if (template.file_type === "docx") {
      const filled = await fillTemplateDocx(db, template.id, snapshot);
      if (filled.unmatched.length) {
        const list = filled.unmatched.slice(0, 3).map((s) => `"${s.slice(0, 40)}"`).join(", ");
        throw new HttpError(422, `Não encontrei no modelo os trechos ${list}. Revise o mapeamento em Configurações → Modelos de contrato.`);
      }
      return Response.json({ ...base, content: filled.text, missingRequired });
    }

    // Modelo em PDF: só com texto extraído. Sem ele, o sistema não emite um contrato diferente do anexado.
    if (!template.raw_extracted_text) {
      throw new HttpError(422, `O modelo "${template.name}" está em PDF e não pode ser preenchido automaticamente. Anexe o mesmo contrato em Word (.docx).`);
    }
    return Response.json({ ...base, content: renderContractContent(template.raw_extracted_text, snapshot), missingRequired });
  } catch (e) {
    return errorResponse(e);
  }
});
