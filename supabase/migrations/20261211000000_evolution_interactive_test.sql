-- Evolution: botões/listas nativos em teste controlado (somente as conversas listadas). Aditiva e idempotente.
-- evolution_interactive = false (padrão) mantém o comportamento atual (menu em texto numerado) para todos.
-- Reversão imediata: desligar a chave no painel ou `update copilot_config set evolution_interactive = false`.
begin;

alter table public.copilot_config add column if not exists evolution_interactive boolean not null default false;
alter table public.copilot_config add column if not exists evolution_test_phones text[] not null default '{}';
alter table public.copilot_config drop constraint if exists copilot_config_evolution_test_phones_check;
alter table public.copilot_config add constraint copilot_config_evolution_test_phones_check
  check (cardinality(evolution_test_phones) <= 10 and array_position(evolution_test_phones, null) is null);

commit;
