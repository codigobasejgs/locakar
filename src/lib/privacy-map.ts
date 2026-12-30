/**
 * Mapa de dados pessoais por categoria (item 24). Finalidade e base legal são PROPOSTAS para validação do encarregado.
 * As chaves são as mesmas de public.simulate_disposal.
 */
export const DATA_MAP: { key: string; label: string; data: string; purpose: string; basis: string; access: string }[] = [
  { key: "cadastros", label: "Cadastro do cliente", data: "Nome, documento, contato, endereço, CNH", purpose: "Fazer e cumprir o contrato de locação", basis: "Execução de contrato", access: "Equipe da locadora. Vai para o provedor de cobrança e de assinatura quando usados." },
  { key: "documentos", label: "Documentos enviados", data: "CNH, comprovante de endereço", purpose: "Conferir habilitação e identidade", basis: "Execução de contrato", access: "Equipe com permissão de operação. Arquivo privado, link de 10 minutos." },
  { key: "vistorias", label: "Vistorias e selfies", data: "Fotos do veículo, selfie da assinatura, assinatura desenhada", purpose: "Comprovar entrega, devolução e quem assinou", basis: "Exercício regular de direitos; biometria exige avaliação própria", access: "Equipe e advogado com acesso ao caso." },
  { key: "telemetria", label: "Sinais de segurança do aparelho", data: "Endereço IP, modelo e sistema do aparelho, versão do app", purpose: "Prevenir fraude na conta, com aviso e aceite no app", basis: "Consentimento ou legítimo interesse, a definir", access: "Dono e administrador, em Segurança. Limpeza atual: 180 dias." },
  { key: "aparelhos", label: "Aparelhos cadastrados", data: "Identificador de notificação e versão do app", purpose: "Enviar avisos do contrato", basis: "Execução de contrato", access: "Sistema de avisos. Limpeza atual: 1 ano sem uso." },
  { key: "ocorrencias", label: "Ocorrências", data: "Relato, fotos e localização, se a pessoa informar", purpose: "Atender pane, acidente ou dano", basis: "Execução de contrato", access: "Equipe da locadora." },
  { key: "comprovantes", label: "Comprovantes de pagamento", data: "Imagem do comprovante, valor e data", purpose: "Confirmar pagamento e guardar prova contábil", basis: "Obrigação legal, com prazo a confirmar pelo contador", access: "Financeiro." },
  { key: "conversas", label: "Conversas do WhatsApp", data: "Mensagens trocadas com o número da locadora", purpose: "Atendimento e registro de combinados", basis: "Execução de contrato", access: "Equipe em Conversas. Com IA ligada, o texto da pergunta vai ao provedor de IA configurado." },
  { key: "mensagens_enviadas", label: "Avisos enviados", data: "Destino, assunto e horário", purpose: "Provar que o aviso foi enviado e evitar repetição", basis: "Legítimo interesse", access: "Equipe da locadora." },
];
