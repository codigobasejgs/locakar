-- Zona Sul / operação de frota (fatia 1): prazo contratual de multa, manutenção por tipo e previsão em dias,
-- categorias e anexo de despesas, e controle de principal condutor. Aditiva e idempotente.
begin;

-- ---------- Multas: data da notificação recebida e prazo contratual (data + N dias) ----------
alter table public.fines add column if not exists notice_date date;
alter table public.fines add column if not exists contract_deadline date;
alter table public.fines add column if not exists receipt_path text check (receipt_path is null or length(receipt_path) <= 300);

-- ---------- Manutenção: tipo e próxima previsão em dias ----------
alter table public.maintenance add column if not exists type text not null default 'other';
alter table public.maintenance drop constraint if exists maintenance_type_check;
alter table public.maintenance add constraint maintenance_type_check
  check (type in ('oil', 'belt', 'tires', 'brakes', 'revision', 'other'));
alter table public.maintenance add column if not exists next_interval_days int check (next_interval_days is null or next_interval_days between 1 and 3650);
alter table public.maintenance add column if not exists next_date date;
alter table public.maintenance add column if not exists receipt_path text check (receipt_path is null or length(receipt_path) <= 300);

-- App do locatário: mesma visão de antes + tipo e próxima data (o motorista vê o que vem pela frente).
create or replace view public.client_vehicle_maintenance as
  select m.id, m.vehicle_id, m.date, m.description, m.current_km, m.next_km, m.status, m.created_at, m.type, m.next_date
  from public.maintenance m
  where m.vehicle_id in (
    select r.vehicle_id from public.rentals r
    where r.client_id = public.current_client_id()
      and r.status in ('active', 'late', 'pending')
  );
revoke all on public.client_vehicle_maintenance from public, anon, authenticated;
grant select on public.client_vehicle_maintenance to authenticated;

-- ---------- Despesas: categorias reais e comprovante/nota anexados ----------
alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses add constraint expenses_category_check
  check (category in ('recurring', 'misc', 'maintenance', 'fuel', 'insurance', 'taxes', 'documents', 'cleaning', 'parts', 'tracking', 'other'));
alter table public.expenses add column if not exists receipt_path text check (receipt_path is null or length(receipt_path) <= 300);

-- ---------- Principal condutor (indicação no Detran/Senatran por veículo) ----------
-- Uma indicação por veículo e motorista; a troca encerra a anterior (ended_at) e abre outra pendente.
create table if not exists public.driver_designations (
  id              text primary key default gen_random_uuid()::text,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  vehicle_id      text not null references public.vehicles(id) on delete cascade,
  client_id       text references public.clients(id) on delete set null,
  status          text not null default 'pending' check (status in ('pending', 'requested', 'approved', 'rejected', 'ended')),
  designated_at   date,
  pending_notes   text check (pending_notes is null or length(pending_notes) <= 1000),
  protocol        text check (protocol is null or length(protocol) <= 80),
  ended_at        date,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists driver_designations_org_vehicle_idx on public.driver_designations (organization_id, vehicle_id, created_at desc);
-- No máximo uma indicação em aberto por veículo (as encerradas ficam como histórico).
create unique index if not exists driver_designations_one_open_idx on public.driver_designations (vehicle_id) where status <> 'ended';
drop trigger if exists set_updated_at on public.driver_designations;
create trigger set_updated_at before update on public.driver_designations for each row execute function public.set_updated_at();

alter table public.driver_designations enable row level security;
revoke all on public.driver_designations from public, anon, authenticated;
grant select, insert, update, delete on public.driver_designations to authenticated;
grant all on public.driver_designations to service_role;
drop policy if exists org_read on public.driver_designations;
drop policy if exists org_insert on public.driver_designations;
drop policy if exists org_update on public.driver_designations;
drop policy if exists org_delete on public.driver_designations;
create policy org_read on public.driver_designations for select to authenticated using (organization_id = (select public.current_org_id()));
create policy org_insert on public.driver_designations for insert to authenticated with check (organization_id = (select public.current_org_id()) and (select public.can_write()));
create policy org_update on public.driver_designations for update to authenticated using (organization_id = (select public.current_org_id()) and (select public.can_write())) with check (organization_id = (select public.current_org_id()) and (select public.can_write()));
create policy org_delete on public.driver_designations for delete to authenticated using (organization_id = (select public.current_org_id()) and (select public.can_write()));

commit;
