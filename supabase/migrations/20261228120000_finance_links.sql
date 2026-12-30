-- Item 04: ligações que evitam contar o mesmo custo duas vezes. Aditiva; nada existente muda de valor.
-- Reversão: alter table ... drop column (o app anterior ignora as colunas).
alter table public.expenses add column if not exists maintenance_id text references public.maintenance(id) on delete set null;
alter table public.fines add column if not exists paid_by text check (paid_by in ('company', 'client'));
create index if not exists expenses_maintenance_idx on public.expenses (maintenance_id) where maintenance_id is not null;
comment on column public.expenses.maintenance_id is 'Serviço da oficina a que a nota pertence: o custo conta uma vez.';
comment on column public.fines.paid_by is 'Quem pagou ao órgão. Vazio = não informado (fica fora das despesas).';

-- A nota só pode apontar para manutenção da mesma locadora.
create or replace function public.expense_maintenance_same_org() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.maintenance_id is not null and not exists (select 1 from public.maintenance m where m.id = new.maintenance_id and m.organization_id = new.organization_id) then
    raise exception 'Manutenção não encontrada nesta locadora.' using errcode = 'P0002';
  end if;
  return new;
end $$;
drop trigger if exists zz_expense_maintenance_org on public.expenses;
create trigger zz_expense_maintenance_org before insert or update of maintenance_id on public.expenses
  for each row execute function public.expense_maintenance_same_org();
