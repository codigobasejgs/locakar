-- Reservas: a tela grava o modelo de contrato escolhido, mas a coluna nunca existiu numa migração. Em banco criado só por elas, "Nova reserva" falhava sempre.
-- Aditiva e repetível: onde a coluna já existir (criada à mão), nada muda. Voltar: não é preciso; a coluna vazia não afeta a versão anterior.
alter table public.reservations add column if not exists contract_template_id text;
