import type { TourDef } from "../../types";

/** Tours dos módulos opcionais (desligados por padrão em locadoras existentes). */
export const expansao: TourDef[] = [
  {
    id: "drivers",
    title: "Principal condutor",
    description: "Quem responde por cada veículo no órgão de trânsito e o que falta regularizar.",
    kind: "modulo", module: "multas", route: "/admin/condutores", permission: "read", minutes: 2, version: 1,
    article: "principal-condutor",
    keywords: ["condutor", "motorista", "indicacao", "detran", "senatran", "protocolo"],
    aliases: ["indicar principal condutor", "trocar motorista do carro"],
    learn: ["ver os veículos sem indicação", "registrar a indicação e o protocolo", "guardar o histórico quando o motorista muda"],
    next: "fines",
    steps: [
      { id: "intro", title: "Principal condutor", content: "Aqui você acompanha quem está indicado como motorista responsável de cada carro da {org}. A indicação é feita no órgão de trânsito; o painel guarda a situação e o protocolo.", target: "drivers-header", quick: true },
      { id: "kpis", title: "O que falta", content: "Veículos regulares, com pendência e sem indicação. Comece pelos que estão sem indicação.", target: "drivers-kpis", quick: true },
      { id: "list", title: "Situação por veículo", content: "Cada cartão mostra o motorista indicado, a data e o protocolo. Se o motorista da locação atual for outro, o aviso aparece em amarelo. Trocar motorista encerra a indicação atual e guarda no histórico.", target: "drivers-list", optional: true },
    ],
  },
  // --- módulos opcionais ---
  {
    id: "importer", title: "Importar frota, clientes e contratos de uma planilha", description: "Traga dados de outro sistema com conferência antes de gravar e desfazer por lote.",
    kind: "modulo", module: "primeiros-passos", route: "/admin/importar", permission: "settings", feature: "mod:importer", minutes: 2, version: 1, article: "importar-planilhas",
    keywords: ["importar", "planilha", "excel", "csv", "migrar"], aliases: ["trazer dados de outro sistema", "subir planilha de clientes"],
    learn: ["escolha o tipo e baixe o modelo", "envie o arquivo e confira as colunas", "revise as linhas"],
    steps: [
      { id: "choose", title: "Escolha o que trazer", content: "Comece pela frota, depois clientes, contratos e saldos. O modelo mostra as colunas certas.", target: "importer-choose", optional: true, quick: true },
      { id: "batches", title: "Importações feitas", content: "Cada arquivo vira um lote. Se algo saiu errado, dá para desfazer o lote enquanto os dados não foram usados.", target: "importer-batches", optional: true },
    ],
  },
  {
    id: "quotes", title: "Receber cotações pelo site e transformar em reserva", description: "Defina grupos e tarifas, envie propostas com prazo e confirme a reserva depois do aceite.",
    kind: "modulo", module: "reservas", route: "/admin/cotacoes", permission: "operate", feature: "mod:quotes", minutes: 2, version: 1, article: "cotacoes-e-reserva-pelo-site",
    keywords: ["cotacao", "proposta", "tarifa", "sinal", "site"], aliases: ["orçamento de aluguel", "cliente pediu preço", "reserva pelo site"],
    learn: ["cadastre grupos e tarifas", "divulgue o link", "acompanhe a proposta"],
    steps: [
      { id: "new", title: "Nova cotação", content: "Use para quem ligou ou mandou mensagem. O preço vem da sua tabela e você pode ajustar.", target: "quotes-new", optional: true, quick: true },
      { id: "header", title: "Pedidos e propostas", content: "Aqui chegam os pedidos do site. O que precisa de decisão aparece primeiro.", target: "quotes-header" },
    ],
  },
  {
    id: "schedule", title: "Usar a agenda da frota por horário", description: "Veja entregas, devoluções, preparo e oficina na mesma linha do tempo e evite dois clientes no mesmo carro.",
    kind: "modulo", module: "reservas", route: "/admin/agenda", permission: "read", feature: "mod:scheduling", minutes: 2, version: 1, article: "agenda-por-horario",
    keywords: ["agenda", "horario", "disponibilidade", "preparo", "calendario"], aliases: ["ver carro livre por hora", "quem fica com o carro amanhã"],
    learn: ["abra a agenda", "escolha o período", "reserve com horário"],
    steps: [
      { id: "board", title: "Frota no tempo", content: "Cada linha é um carro. Espaço vazio é carro livre.", target: "schedule-board", optional: true, quick: true },
      { id: "controls", title: "Período", content: "Mude o dia ou a semana. O botão Hoje volta para agora.", target: "schedule-controls", optional: true },
      { id: "new", title: "Reservar com horário", content: "Retirada e devolução com hora. O preparo entra na conta.", target: "schedule-new", optional: true },
    ],
  },
  {
    id: "swaps", title: "Trocar o carro, estender a locação ou resolver um atraso", description: "Veja quais atrasos atrapalham a próxima reserva e proponha a mudança com aceite do locatário.",
    kind: "modulo", module: "locacoes", route: "/admin/trocas", permission: "operate", feature: "mod:swaps", minutes: 2, version: 1, article: "troca-extensao-e-atraso",
    keywords: ["troca", "extensao", "atraso", "aditivo", "carro reserva"], aliases: ["trocar o carro do cliente", "aumentar o prazo da locação"],
    learn: ["veja os riscos", "proponha a mudança", "envie o link"],
    steps: [
      { id: "risks", title: "Próxima ação", content: "O que pode atrasar o próximo cliente, em ordem de urgência.", target: "swaps-risks", optional: true, quick: true },
      { id: "list", title: "Trocas e extensões", content: "Acompanhe o que espera resposta e o que já pode ser concluído.", target: "swaps-list", optional: true },
    ],
  },
  {
    id: "companies", title: "Alugar para empresas com condutores autorizados", description: "Separe quem paga de quem dirige, com centro de custo e autorização por período.",
    kind: "modulo", module: "clientes", route: "/admin/empresas", permission: "operate", feature: "mod:corporate", minutes: 2, version: 1, article: "empresas-e-condutores",
    keywords: ["empresa", "condutor", "frota", "centro de custo", "pessoa juridica"], aliases: ["alugar para pj", "funcionario dirigindo o carro"],
    learn: ["escolha a empresa", "autorize os condutores", "informe quem está com cada carro"],
    steps: [
      { id: "pick", title: "Escolha a empresa", content: "Tudo nesta tela muda conforme a empresa escolhida.", target: "companies-pick", optional: true, quick: true },
      { id: "new", title: "Autorizar condutor", content: "A autorização tem começo e fim. Fora do período a pessoa não pode ser escolhida.", target: "companies-new", optional: true },
    ],
  },
  {
    id: "tasks", title: "Dividir tarefas e assumir conversas do WhatsApp", description: "Defina responsável, prazo e próxima ação. Assumir uma conversa pausa o robô.",
    kind: "modulo", module: "operacao-diaria", route: "/admin/tarefas", permission: "read", feature: "mod:team_inbox", minutes: 2, version: 1, article: "tarefas-da-equipe",
    keywords: ["tarefa", "responsavel", "prazo", "equipe", "atendimento"], aliases: ["parar o robô do whatsapp", "quem vai resolver"],
    learn: ["crie a tarefa", "acompanhe", "assuma a conversa"],
    steps: [
      { id: "filters", title: "Filtros", content: "Veja as suas tarefas, as atrasadas ou uma área.", target: "tasks-filters", optional: true, quick: true },
      { id: "list", title: "A fazer", content: "Prazo mais próximo primeiro. Abra a origem para ver a conversa ou a multa.", target: "tasks-list", optional: true },
      { id: "new", title: "Nova tarefa", content: "Responsável, prazo e próxima ação.", target: "tasks-new", optional: true },
    ],
  },
  {
    id: "workshop", title: "Programar a oficina pela quilometragem", description: "Calcule a próxima revisão pelo uso real e pare o carro sem atrapalhar reservas.",
    kind: "modulo", module: "manutencao", route: "/admin/oficina", permission: "operate", feature: "mod:predictive_maintenance", minutes: 2, version: 1, article: "oficina-programada",
    keywords: ["revisao", "quilometragem", "oficina", "preventiva", "km"], aliases: ["quando trocar o óleo", "programar revisão"],
    learn: ["veja as próximas revisões", "registre a quilometragem", "programe a parada"],
    steps: [
      { id: "next", title: "Próximas revisões", content: "Ordenadas pela data provável.", target: "workshop-next", optional: true, quick: true },
      { id: "review", title: "Leituras para conferir", content: "Números estranhos esperam sua aprovação antes de valer.", target: "workshop-review", optional: true },
      { id: "new", title: "Registrar km", content: "Uma leitura nova melhora a previsão.", target: "workshop-new", optional: true },
    ],
  },
  {
    id: "inspections", title: "Comparar a vistoria de entrega com a de devolução", description: "Veja as fotos lado a lado, marque diferenças e registre orçamento e contestação.",
    kind: "modulo", module: "vistorias", route: "/admin/vistorias", permission: "operate", feature: "mod:guided_inspection", minutes: 2, version: 1, article: "comparar-vistorias",
    keywords: ["avaria", "comparar", "fotos", "dano", "devolucao"], aliases: ["carro voltou riscado", "cobrar avaria"],
    learn: ["escolha a locação", "marque a diferença", "confirme e apresente"],
    steps: [
      { id: "angles", title: "Ângulos", content: "Escolha a parte do carro para comparar.", target: "inspections-angles", optional: true, quick: true },
      { id: "compare", title: "Lado a lado", content: "Entrega à esquerda, devolução à direita.", target: "inspections-compare", optional: true },
      { id: "findings", title: "Apontamentos", content: "Cada diferença com situação, orçamento e resposta.", target: "inspections-findings", optional: true },
    ],
  },
  {
    id: "deposits", title: "Controlar a caução do começo ao fim", description: "Registre recebimento, retenção com contestação e devolução no mesmo extrato.",
    kind: "modulo", module: "financeiro", route: "/admin/caucoes", permission: "read", feature: "mod:deposits", minutes: 2, version: 1, article: "extrato-de-caucao",
    keywords: ["caucao", "garantia", "retencao", "devolver", "deposito"], aliases: ["devolver caução", "descontar da caução"],
    learn: ["abra o extrato", "registre o recebimento", "proponha a retenção"],
    steps: [
      { id: "header", title: "Cauções", content: "Quem deixou garantia e quanto falta devolver.", target: "deposits-header", quick: true },
      { id: "statement", title: "Extrato", content: "Cada movimento com data, motivo e situação.", target: "deposits-statement", optional: true },
    ],
  },
  {
    id: "reconciliation", title: "Conferir o que o banco e os provedores pagaram", description: "Encontre pagamento sem parcela, valor diferente e pagamento em duplicidade.",
    kind: "modulo", module: "financeiro", route: "/admin/conciliacao", permission: "finance", feature: "mod:reconciliation", minutes: 2, version: 1, article: "conciliar-recebimentos",
    keywords: ["conciliacao", "extrato", "divergencia", "ofx", "taxa"], aliases: ["conferir extrato do banco", "pix sem identificação"],
    learn: ["importe o extrato", "veja o que não bateu", "resolva um por um"],
    steps: [
      { id: "list", title: "Lançamentos", content: "Comece pelos divergentes.", target: "reconciliation-list", optional: true, quick: true },
      { id: "new", title: "Importar extrato", content: "Arquivo do banco em OFX ou CSV.", target: "reconciliation-new", optional: true },
    ],
  },
  {
    id: "autopix", title: "Preparar o Pix Automático", description: "Registre a autorização do locatário, o limite e o cancelamento.",
    kind: "modulo", module: "pagamentos", route: "/admin/pixautomatico", permission: "finance", feature: "mod:auto_pix", minutes: 2, version: 1, article: "pix-automatico",
    keywords: ["pix automatico", "debito", "autorizacao", "recorrente"], aliases: ["cobrar todo mês no pix", "debito automatico"],
    learn: ["registre o pedido", "espere o aceite", "agende a cobrança"],
    steps: [
      { id: "list", title: "Autorizações", content: "Situação e limite de cada locatário.", target: "autopix-list", optional: true, quick: true },
      { id: "new", title: "Nova autorização", content: "O locatário precisa aprovar no banco dele.", target: "autopix-new", optional: true },
    ],
  },
  {
    id: "margins", title: "Saber se o carro dá lucro e até onde dar desconto", description: "Veja ocupação, custo e margem por veículo e simule o preço mínimo.",
    kind: "modulo", module: "financeiro", route: "/admin/margem", permission: "finance", feature: "mod:margins", minutes: 2, version: 1, article: "margem-por-veiculo",
    keywords: ["margem", "lucro", "preco minimo", "desconto", "ocupacao"], aliases: ["quanto posso dar de desconto", "carro dá lucro"],
    learn: ["complete os custos", "leia a tabela", "simule o preço"],
    steps: [
      { id: "table", title: "Por veículo", content: "Ordenado por resultado. O que falta para fechar a conta fica indicado.", target: "margins-table", optional: true, quick: true },
      { id: "price", title: "Simular preço", content: "Veja o efeito do desconto antes de oferecer.", target: "margins-price", optional: true },
    ],
  },
  {
    id: "closing", title: "Fechar o mês e mandar para o contador", description: "Confira os lançamentos por natureza e gere um arquivo que não muda depois.",
    kind: "modulo", module: "financeiro", route: "/admin/fechamento", permission: "finance", feature: "mod:closing", minutes: 2, version: 1, article: "fechamento-contabil",
    keywords: ["fechamento", "contador", "contabil", "exportar", "mes"], aliases: ["arquivo para o contador", "fechar o mês"],
    learn: ["confira o mês", "feche", "envie o arquivo"],
    steps: [
      { id: "lines", title: "Lançamentos", content: "O que entra no mês, com natureza e origem.", target: "closing-lines", optional: true, quick: true },
      { id: "new", title: "Fechar mês", content: "Depois de fechar, os números não mudam mais.", target: "closing-new", optional: true },
    ],
  },
  {
    id: "owners", title: "Calcular o repasse de donos de veículos", description: "Defina a participação por carro, apure o mês e libere o extrato.",
    kind: "modulo", module: "financeiro", route: "/admin/proprietarios", permission: "finance", feature: "mod:owners", minutes: 2, version: 1, article: "proprietarios-e-repasses",
    keywords: ["proprietario", "repasse", "investidor", "participacao", "comissao"], aliases: ["carro de terceiros", "pagar o dono do carro"],
    learn: ["cadastre a pessoa e a participação", "confira a apuração", "aprove e registre o pagamento"],
    steps: [
      { id: "payout", title: "Apuração do mês", content: "Base, percentual e valor de cada carro.", target: "owners-payout", optional: true, quick: true },
      { id: "new", title: "Proprietário", content: "Cadastre a pessoa antes da participação.", target: "owners-new", optional: true },
    ],
  },
  {
    id: "cases", title: "Montar um caso com provas em ordem", description: "Reúna contrato, vistoria, cobrança e multa em uma linha do tempo e libere só este caso ao advogado.",
    kind: "modulo", module: "juridico", route: "/admin/juridico", permission: "read", feature: "mod:legal_cases", minutes: 2, version: 1, article: "casos-juridicos",
    keywords: ["caso", "processo", "advogado", "prova", "dossie"], aliases: ["juntar provas para o advogado", "cliente vai processar"],
    learn: ["abra o caso", "complete", "leia a linha do tempo"],
    steps: [
      { id: "list", title: "Casos", content: "Situação, prazo e responsável.", target: "cases-list", optional: true, quick: true },
      { id: "new", title: "Abrir caso", content: "Comece pela locação: o resto é vinculado a ela.", target: "cases-new", optional: true },
    ],
  },
  {
    id: "disputes", title: "Tratar contestação, acordo e notificação", description: "Pause só a cobrança contestada, registre a decisão e formalize o acordo.",
    kind: "modulo", module: "juridico", route: "/admin/contestacoes", permission: "operate", feature: "mod:disputes", minutes: 2, version: 1, article: "contestacoes-e-acordos",
    keywords: ["contestacao", "acordo", "notificacao", "divida", "parcelar"], aliases: ["cliente não concorda com a cobrança", "fazer acordo"],
    learn: ["registre a contestação", "decida", "faça o acordo"],
    steps: [
      { id: "list", title: "Contestações", content: "O que está em análise e o que já foi decidido.", target: "disputes-list", optional: true, quick: true },
      { id: "agreements", title: "Acordos", content: "As novas parcelas só valem depois de aprovadas.", target: "disputes-agreements", optional: true },
      { id: "new", title: "Nova contestação", content: "Pausa só o item escolhido.", target: "disputes-new", optional: true },
    ],
  },
  {
    id: "fineprotocol", title: "Descobrir quem estava com o carro na hora da multa", description: "Compare o horário da infração com contratos e trocas e registre cada protocolo.",
    kind: "modulo", module: "multas", route: "/admin/autuacoes", permission: "operate", feature: "mod:fine_protocol", minutes: 2, version: 1, article: "multas-com-protocolo",
    keywords: ["autuacao", "multa", "condutor", "protocolo", "recurso"], aliases: ["quem levou a multa", "indicar condutor da multa"],
    learn: ["registre a multa", "veja quem estava com o carro", "confirme com evidência"],
    steps: [
      { id: "list", title: "Multas", content: "Abra uma multa e veja quem estava com o carro.", target: "fineprotocol-list", optional: true, quick: true },
      { id: "new", title: "Registrar multa", content: "O número do auto evita cadastro repetido.", target: "fineprotocol-new", optional: true },
    ],
  },
  {
    id: "clauses", title: "Revisar cláusulas e fazer aditivos", description: "Guarde versões aprovadas, compare mudanças e confira o contrato antes de assinar.",
    kind: "modulo", module: "contratos", route: "/admin/clausulas", permission: "operate", feature: "mod:clause_review", minutes: 2, version: 1, article: "revisar-clausulas-e-aditivos",
    keywords: ["clausula", "aditivo", "revisao", "versao", "contrato"], aliases: ["mudar cláusula do contrato", "alterar contrato assinado"],
    learn: ["cadastre a cláusula", "compare", "aprove e coloque em vigor"],
    steps: [
      { id: "list", title: "Biblioteca", content: "Cláusulas com a versão em vigor.", target: "clauses-list", optional: true, quick: true },
      { id: "check", title: "Conferir contrato", content: "Encontra lacuna e valor diferente antes de assinar.", target: "clauses-check", optional: true },
      { id: "new", title: "Nova cláusula", content: "Começa como rascunho.", target: "clauses-new", optional: true },
    ],
  },
  {
    id: "extsign", title: "Assinar um contrato pelo GOV.BR", description: "Gere o PDF, envie aos signatários e confira a assinatura no VALIDAR antes de concluir.",
    kind: "modulo", module: "contratos", route: "/admin/assinaturas", permission: "operate", feature: "mod:external_signature", minutes: 2, version: 1, article: "assinatura-govbr",
    keywords: ["govbr", "assinatura", "validar", "iti", "digital"], aliases: ["assinar pelo gov.br", "assinatura avançada"],
    learn: ["gere o documento", "peça a assinatura", "envie o PDF assinado"],
    steps: [
      { id: "how", title: "Como funciona", content: "Três passos e os links oficiais.", target: "extsign-how", optional: true, quick: true },
      { id: "list", title: "Documentos", content: "Situação e histórico de conferências.", target: "extsign-list", optional: true },
      { id: "new", title: "Novo documento", content: "Gera o PDF com código e versão.", target: "extsign-new", optional: true },
    ],
  },
  {
    id: "privacy", title: "Responder pedidos de dados pessoais e preservar provas", description: "Registre o pedido, confirme a identidade, responda e proteja documentos de um processo.",
    kind: "modulo", module: "seguranca", route: "/admin/privacidade", permission: "settings", feature: "mod:privacy", minutes: 2, version: 1, article: "privacidade-e-preservacao",
    keywords: ["lgpd", "privacidade", "dados pessoais", "excluir", "preservar"], aliases: ["cliente pediu para apagar os dados", "não deixar apagar documento"],
    learn: ["registre o pedido", "confirme e revise", "responda"],
    steps: [
      { id: "requests", title: "Pedidos", content: "Do recebimento à resposta.", target: "privacy-requests", optional: true, quick: true },
      { id: "holds", title: "Preservações", content: "O que não pode ser excluído agora.", target: "privacy-holds", optional: true },
      { id: "map", title: "Mapa de dados", content: "O que guardamos, por quê e por quanto tempo.", target: "privacy-map", optional: true },
    ],
  },
  {
    id: "units", title: "Trabalhar com mais de uma loja", description: "Cadastre unidades com horário e fuso próprios e transfira veículos.",
    kind: "modulo", module: "empresa", route: "/admin/unidades", permission: "read", feature: "mod:branches", minutes: 2, version: 1, article: "unidades-e-patios",
    keywords: ["filial", "patio", "loja", "transferencia", "unidade"], aliases: ["tenho duas lojas", "mandar carro para outra loja"],
    learn: ["cadastre a unidade", "transfira um carro", "confirme saída e chegada"],
    steps: [
      { id: "list", title: "Unidades", content: "Horário, fuso e preparo de cada loja.", target: "units-list", optional: true, quick: true },
      { id: "transfers", title: "Transferências", content: "Carros a caminho e agendados.", target: "units-transfers", optional: true },
      { id: "new", title: "Nova unidade", content: "Loja, pátio ou ponto de entrega.", target: "units-new", optional: true },
    ],
  },
  {
    id: "telemetry", title: "Usar os alertas do rastreador", description: "Veja leitura atrasada, quilometragem diferente e uso fora da locação.",
    kind: "modulo", module: "rastreamento", route: "/admin/telemetria", permission: "operate", feature: "mod:telemetry_exceptions", minutes: 2, version: 1, article: "alertas-do-rastreador",
    keywords: ["rastreador", "gps", "alerta", "hodometro", "telemetria"], aliases: ["carro andou sem contrato", "rastreador parado"],
    learn: ["comece pelo que precisa de atenção", "confira a idade da leitura", "registre a quilometragem"],
    steps: [
      { id: "exceptions", title: "Precisa de atenção", content: "Motivo e hora de cada alerta.", target: "telemetry-exceptions", optional: true, quick: true },
      { id: "header", title: "Última leitura", content: "De quando é a informação de cada carro.", target: "telemetry-header" },
    ],
  },
  {
    id: "sources", title: "Consultar feriados, municípios e preço de combustível", description: "Veja dados públicos com data e origem, e importe a série da ANP.",
    kind: "modulo", module: "integracoes", route: "/admin/fontes", permission: "read", feature: "mod:public_sources", minutes: 2, version: 1, article: "fontes-publicas",
    keywords: ["feriado", "municipio", "combustivel", "anp", "fonte"], aliases: ["preço médio da gasolina", "é feriado"],
    learn: ["consulte", "importe o combustível", "ligue só o que usa"],
    steps: [
      { id: "lookup", title: "Consultas", content: "Feriados e municípios com data e origem.", target: "sources-lookup", optional: true, quick: true },
      { id: "fuel", title: "Combustível", content: "Preço médio importado da ANP.", target: "sources-fuel", optional: true },
    ],
  },
];
