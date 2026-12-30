-- Fundação dos módulos opcionais, unidades, centros de custo, posse e ocupação por horário (itens 09, 10 e 26).
-- Tudo aditivo. Nada muda para locadoras existentes: sem linha em org_modules o módulo está DESLIGADO.
-- Reversão: desligar os módulos (org_modules.enabled = false). As colunas novas são opcionais e o app anterior as ignora.

-- ============================================================================
-- 1. Liberação por locadora e permissões
-- ============================================================================
create table if not exists public.org_modules (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  module text not null check (module in ('quotes', 'scheduling', 'corporate', 'swaps', 'deposits', 'reconciliation', 'auto_pix', 'team_inbox', 'predictive_maintenance',
    'guided_inspection', 'margins', 'legal_cases', 'clause_review', 'external_signature', 'fine_protocol', 'disputes', 'privacy', 'telemetry_exceptions',
    'branches', 'owners', 'closing', 'public_sources', 'importer')),
  enabled boolean not null default false,
  settings jsonb not null default '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (organization_id, module)
);
alter table public.org_modules enable row level security;
revoke all on public.org_modules from public, anon, authenticated;
grant select on public.org_modules to authenticated;
grant all on public.org_modules to service_role;
drop policy if exists org_modules_read on public.org_modules;
create policy org_modules_read on public.org_modules for select to authenticated using (organization_id = public.current_org_id() or public.is_platform_admin());

create or replace function public.org_module_on(p_org uuid, p_module text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select m.enabled from public.org_modules m where m.organization_id = p_org and m.module = p_module), false);
$$;
create or replace function public.org_module_setting(p_org uuid, p_module text, p_key text, p_default text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select m.settings ->> p_key from public.org_modules m where m.organization_id = p_org and m.module = p_module), p_default);
$$;

/** Mesma matriz de src/lib/permissions.ts, conferida em scripts/check-modules.ts. */
create or replace function public.role_can(p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case public.current_org_role()
    when 'owner' then true when 'admin' then true
    when 'manager' then p_perm in ('read', 'operate', 'finance')
    when 'finance' then p_perm in ('read', 'finance')
    when 'operator' then p_perm in ('read', 'operate')
    when 'viewer' then p_perm = 'read' else false end;
$$;

/** Porta única das ações de módulo: locadora da sessão, módulo ligado, papel e assinatura em dia. Devolve a locadora. */
create or replace function public.require_module(p_module text, p_perm text default 'operate') returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.current_org_id();
begin
  if v is null then raise exception 'Sessão sem locadora.' using errcode = '42501'; end if;
  if not public.org_module_on(v, p_module) then raise exception 'Este recurso não está ativo para a sua locadora.' using errcode = '42501'; end if;
  if not public.role_can(p_perm) then raise exception 'Seu perfil não permite esta ação.' using errcode = '42501'; end if;
  if p_perm <> 'read' and not public.can_write() then raise exception 'Locadora suspensa ou perfil somente leitura.' using errcode = '42501'; end if;
  return v;
end $$;

create or replace function public.log_action(p_org uuid, p_action text, p_entity text, p_id text, p_details jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.audit_log (organization_id, actor_type, actor_id, action, entity, entity_id, details)
  values (p_org, case when (select auth.uid()) is null then 'system' else 'staff' end, (select auth.uid())::text, p_action, p_entity, p_id, coalesce(p_details, '{}'::jsonb));
$$;

/** O registro existe e é desta locadora? Lança em vez de revelar que existe em outra. */
create or replace function public.assert_org(p_org uuid, p_table text, p_id text, p_label text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare ok boolean;
begin
  execute format('select exists (select 1 from public.%I where id::text = $1 and organization_id = $2)', p_table) into ok using p_id, p_org;
  if not ok then raise exception '% não encontrado(a).', p_label using errcode = 'P0002'; end if;
end $$;

/** Padrão das tabelas de módulo: leitura pela RLS, escrita só pelas funções. */
create or replace function public.secure_module_table(p_table text, p_module text, p_perm text default 'read') returns void
language plpgsql set search_path = '' as $$
begin
  execute format('alter table public.%I enable row level security', p_table);
  execute format('revoke all on public.%I from public, anon, authenticated', p_table);
  execute format('grant select on public.%I to authenticated', p_table);
  execute format('grant all on public.%I to service_role', p_table);
  execute format('drop policy if exists module_read on public.%I', p_table);
  execute format('create policy module_read on public.%I for select to authenticated using (organization_id = public.current_org_id() and public.role_can(%L) and public.org_module_on(organization_id, %L))', p_table, p_perm, p_module);
end $$;
revoke all on function public.secure_module_table(text, text, text), public.log_action(uuid, text, text, text, jsonb), public.assert_org(uuid, text, text, text),
  public.org_module_setting(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.org_module_on(uuid, text), public.role_can(text), public.require_module(text, text) from public, anon;
grant execute on function public.org_module_on(uuid, text), public.role_can(text), public.require_module(text, text) to authenticated, service_role;
grant execute on function public.log_action(uuid, text, text, text, jsonb), public.assert_org(uuid, text, text, text), public.org_module_setting(uuid, text, text, text) to service_role;

/** Liga ou desliga um módulo. Só a equipe da plataforma; fica na auditoria. */
create or replace function public.set_org_module(p_org uuid, p_module text, p_enabled boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_platform_admin() then raise exception 'Acesso restrito.' using errcode = '42501'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe o motivo da mudança.' using errcode = 'P0001'; end if;
  insert into public.org_modules (organization_id, module, enabled, updated_by, updated_at) values (p_org, p_module, p_enabled, (select auth.uid()), now())
  on conflict (organization_id, module) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now();
  insert into public.platform_audit (actor_id, action, organization_id, details)
  values ((select auth.uid()), 'module_' || case when p_enabled then 'on' else 'off' end, p_org, jsonb_build_object('module', p_module, 'reason', trim(p_reason)));
end $$;
/** Preferências do módulo (prazos, minutos de preparo...). Dono ou administrador da locadora. */
create or replace function public.save_module_settings(p_module text, p_settings jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module(p_module, 'settings');
begin
  if jsonb_typeof(p_settings) <> 'object' or pg_column_size(p_settings) > 8000 then raise exception 'Preferências inválidas.' using errcode = 'P0001'; end if;
  update public.org_modules set settings = settings || p_settings, updated_by = (select auth.uid()), updated_at = now() where organization_id = v and module = p_module;
  perform public.log_action(v, 'module_settings', 'org_modules', p_module, p_settings);
end $$;
revoke all on function public.set_org_module(uuid, text, boolean, text), public.save_module_settings(text, jsonb) from public, anon;
grant execute on function public.set_org_module(uuid, text, boolean, text), public.save_module_settings(text, jsonb) to authenticated;

-- ============================================================================
-- 2. Unidades e centros de custo
-- ============================================================================
create table if not exists public.units (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9-]{1,12}$'),
  name text not null check (length(name) between 2 and 80),
  timezone text not null default 'America/Sao_Paulo',
  address text, city text, state text, cep text, phone text,
  -- {"1":["08:00","18:00"], ...} com 0 = domingo. Dia ausente = fechado. Vazio = sem restrição.
  hours jsonb not null default '{}'::jsonb,
  prep_minutes integer not null default 0 check (prep_minutes between 0 and 1440),
  is_default boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organization_id, code)
);
create unique index if not exists units_one_default_idx on public.units (organization_id) where is_default;
select public.secure_module_table('units', 'branches');
-- A agenda também usa unidades: leitura liberada para quem lê a locadora.
drop policy if exists module_read on public.units;
create policy module_read on public.units for select to authenticated using (organization_id = public.current_org_id());

create table if not exists public.cost_centers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- Preenchido: centro de custo do cliente empresa. Vazio: centro de custo da própria locadora.
  client_id text references public.clients(id) on delete cascade,
  unit_id uuid references public.units(id) on delete set null,
  code text not null check (length(code) between 1 and 30),
  name text not null check (length(name) between 2 and 80),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists cost_centers_code_idx on public.cost_centers (organization_id, coalesce(client_id, ''), lower(code));
select public.secure_module_table('cost_centers', 'corporate');
drop policy if exists module_read on public.cost_centers;
create policy module_read on public.cost_centers for select to authenticated
  using (organization_id = public.current_org_id() and (public.org_module_on(organization_id, 'corporate') or public.org_module_on(organization_id, 'branches')));

alter table public.vehicles add column if not exists unit_id uuid references public.units(id) on delete set null;
alter table public.rentals
  add column if not exists unit_id uuid references public.units(id) on delete set null,
  add column if not exists return_unit_id uuid references public.units(id) on delete set null,
  add column if not exists payer_client_id text references public.clients(id) on delete set null,
  add column if not exists cost_center_id uuid references public.cost_centers(id) on delete set null,
  add column if not exists prep_minutes integer check (prep_minutes between 0 and 1440);
alter table public.reservations
  add column if not exists start_time text check (start_time is null or start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add column if not exists end_time text check (end_time is null or end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add column if not exists unit_id uuid references public.units(id) on delete set null,
  add column if not exists return_unit_id uuid references public.units(id) on delete set null,
  add column if not exists prep_minutes integer check (prep_minutes between 0 and 1440),
  add column if not exists quote_id uuid,
  -- true = controlada por horário (agenda ligada). As demais seguem a regra antiga, por dia inteiro.
  add column if not exists hourly boolean not null default false;
-- A regra antiga (dia inteiro) continua igual para quem não usa a agenda por horário.
alter table public.reservations drop constraint if exists reservations_no_overlap;
alter table public.reservations add constraint reservations_no_overlap
  exclude using gist (vehicle_id with =, daterange(start_date, end_date, '[]') with &&) where (status in ('pending', 'confirmed') and not hourly);
alter table public.expenses
  add column if not exists unit_id uuid references public.units(id) on delete set null,
  add column if not exists cost_center_id uuid references public.cost_centers(id) on delete set null;
alter table public.maintenance
  add column if not exists block_from timestamptz,
  add column if not exists block_to timestamptz,
  add column if not exists block_status text check (block_status in ('proposed', 'approved', 'cancelled'));
alter table public.maintenance drop constraint if exists maintenance_block_order;
alter table public.maintenance add constraint maintenance_block_order check (block_to is null or block_from is null or block_to > block_from);

create or replace function public.unit_tz(p_org uuid, p_unit uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select timezone from public.units where id = p_unit and organization_id = p_org),
                  (select timezone from public.units where organization_id = p_org and is_default),
                  (select timezone from public.organizations where id = p_org), 'America/Sao_Paulo');
$$;

create or replace function public.save_unit(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('branches', 'settings'); v_id uuid; v_tz text := coalesce(nullif(p->>'timezone', ''), 'America/Sao_Paulo'); d record;
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz) then raise exception 'Fuso horário inválido.' using errcode = 'P0001'; end if;
  for d in select key, value from jsonb_each(coalesce(p->'hours', '{}'::jsonb)) loop
    if d.key !~ '^[0-6]$' or jsonb_array_length(d.value) <> 2 or (d.value->>0)::time >= (d.value->>1)::time then raise exception 'Horário de funcionamento inválido.' using errcode = 'P0001'; end if;
  end loop;
  if p_id is null then
    insert into public.units (organization_id, code, name, timezone, address, city, state, cep, phone, hours, prep_minutes, is_default)
    values (v, upper(trim(p->>'code')), trim(p->>'name'), v_tz, p->>'address', p->>'city', upper(p->>'state'), p->>'cep', p->>'phone', coalesce(p->'hours', '{}'), coalesce((p->>'prepMinutes')::int, 0),
            not exists (select 1 from public.units where organization_id = v and is_default)) returning id into v_id;
  else
    perform public.assert_org(v, 'units', p_id::text, 'Unidade');
    update public.units set code = upper(trim(p->>'code')), name = trim(p->>'name'), timezone = v_tz, address = p->>'address', city = p->>'city', state = upper(p->>'state'), cep = p->>'cep', phone = p->>'phone',
      hours = coalesce(p->'hours', hours), prep_minutes = coalesce((p->>'prepMinutes')::int, prep_minutes), active = coalesce((p->>'active')::boolean, active) where id = p_id returning id into v_id;
    if exists (select 1 from public.units where id = v_id and is_default and not active) then raise exception 'A unidade padrão não pode ser desativada.' using errcode = 'P0001'; end if;
  end if;
  perform public.log_action(v, 'unit_saved', 'units', v_id::text, p);
  return v_id;
end $$;

create or replace function public.save_cost_center(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.current_org_id(); v_id uuid; v_client text := nullif(p->>'clientId', '');
begin
  perform public.require_module(case when public.org_module_on(v, 'corporate') then 'corporate' else 'branches' end, 'operate');
  if v_client is not null then perform public.assert_org(v, 'clients', v_client, 'Empresa'); end if;
  if nullif(p->>'unitId', '') is not null then perform public.assert_org(v, 'units', p->>'unitId', 'Unidade'); end if;
  if p_id is null then
    insert into public.cost_centers (organization_id, client_id, unit_id, code, name) values (v, v_client, nullif(p->>'unitId', '')::uuid, trim(p->>'code'), trim(p->>'name')) returning id into v_id;
  else
    perform public.assert_org(v, 'cost_centers', p_id::text, 'Centro de custo');
    update public.cost_centers set code = trim(p->>'code'), name = trim(p->>'name'), active = coalesce((p->>'active')::boolean, active) where id = p_id returning id into v_id;
  end if;
  perform public.log_action(v, 'cost_center_saved', 'cost_centers', v_id::text, p);
  return v_id;
end $$;

-- ============================================================================
-- 3. Empresa pagadora, responsáveis e condutores por vigência
-- ============================================================================
create table if not exists public.client_contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  client_id text not null references public.clients(id) on delete cascade,
  name text not null check (length(name) between 3 and 120),
  role text not null default 'responsible' check (role in ('responsible', 'signer', 'finance')),
  cpf text, email text, phone text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.client_drivers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_client_id text not null references public.clients(id) on delete cascade,
  driver_client_id text not null references public.clients(id) on delete cascade,
  cost_center_id uuid references public.cost_centers(id) on delete set null,
  valid_from date not null,
  valid_to date,
  created_by uuid, created_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from), check (company_client_id <> driver_client_id)
);
create index if not exists client_drivers_company_idx on public.client_drivers (organization_id, company_client_id);

/** Quem esteve com o veículo, com hora. Correção não apaga: marca a linha como substituída. */
create table if not exists public.vehicle_possession (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id text not null references public.vehicles(id) on delete cascade,
  rental_id text references public.rentals(id) on delete set null,
  driver_client_id text references public.clients(id) on delete set null,
  payer_client_id text references public.clients(id) on delete set null,
  from_at timestamptz not null,
  to_at timestamptz,
  source text not null default 'manual' check (source in ('rental', 'swap', 'driver_change', 'manual')),
  note text,
  created_by uuid, created_at timestamptz not null default now(), superseded_at timestamptz,
  check (to_at is null or to_at > from_at)
);
create index if not exists vehicle_possession_idx on public.vehicle_possession (vehicle_id, from_at) where superseded_at is null;
create index if not exists vehicle_possession_rental_idx on public.vehicle_possession (rental_id) where superseded_at is null;
select public.secure_module_table(t, 'corporate') from unnest(array['client_contacts', 'client_drivers']) t;
-- Posse também serve a trocas e multas.
select public.secure_module_table('vehicle_possession', 'corporate');
drop policy if exists module_read on public.vehicle_possession;
create policy module_read on public.vehicle_possession for select to authenticated using (organization_id = public.current_org_id() and public.role_can('read'));

/** Um veículo só pode estar com uma pessoa por vez, mesmo com duas gravações simultâneas. */
create or replace function public.possession_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.superseded_at is not null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('possession:' || new.vehicle_id, 0));
  if exists (select 1 from public.vehicle_possession p where p.vehicle_id = new.vehicle_id and p.id <> new.id and p.superseded_at is null
             and p.from_at < coalesce(new.to_at, 'infinity') and new.from_at < coalesce(p.to_at, 'infinity')) then
    raise exception 'O veículo já está com outra pessoa neste horário.' using errcode = '23P01';
  end if;
  return new;
end $$;
drop trigger if exists possession_guard on public.vehicle_possession;
create trigger possession_guard before insert or update on public.vehicle_possession for each row execute function public.possession_guard();

create or replace function public.save_client_contact(p_client text, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('corporate', 'operate'); v_id uuid;
begin
  perform public.assert_org(v, 'clients', p_client, 'Empresa');
  if nullif(p->>'id', '') is null then
    insert into public.client_contacts (organization_id, client_id, name, role, cpf, email, phone)
    values (v, p_client, trim(p->>'name'), coalesce(nullif(p->>'role', ''), 'responsible'), nullif(p->>'cpf', ''), lower(nullif(p->>'email', '')), nullif(p->>'phone', '')) returning id into v_id;
  else
    update public.client_contacts set name = trim(p->>'name'), role = coalesce(nullif(p->>'role', ''), role), cpf = nullif(p->>'cpf', ''), email = lower(nullif(p->>'email', '')), phone = nullif(p->>'phone', ''),
      active = coalesce((p->>'active')::boolean, active) where id = (p->>'id')::uuid and organization_id = v and client_id = p_client returning id into v_id;
    if v_id is null then raise exception 'Responsável não encontrado.' using errcode = 'P0002'; end if;
  end if;
  perform public.log_action(v, 'client_contact_saved', 'client_contacts', v_id::text, jsonb_build_object('client', p_client));
  return v_id;
end $$;

create or replace function public.link_client_driver(p_company text, p_driver text, p_from date, p_to date default null, p_cost_center uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('corporate', 'operate'); v_id uuid;
begin
  perform public.assert_org(v, 'clients', p_company, 'Empresa');
  perform public.assert_org(v, 'clients', p_driver, 'Condutor');
  if p_cost_center is not null then perform public.assert_org(v, 'cost_centers', p_cost_center::text, 'Centro de custo'); end if;
  if not exists (select 1 from public.clients where id = p_company and doc_type = 'cnpj') then raise exception 'O pagador precisa ser um cliente com CNPJ.' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('driver:' || p_company || p_driver, 0));
  if exists (select 1 from public.client_drivers d where d.company_client_id = p_company and d.driver_client_id = p_driver and d.valid_from <= coalesce(p_to, 'infinity'::date) and p_from <= coalesce(d.valid_to, 'infinity'::date)) then
    raise exception 'Este condutor já está autorizado neste período.' using errcode = '23P01';
  end if;
  insert into public.client_drivers (organization_id, company_client_id, driver_client_id, cost_center_id, valid_from, valid_to, created_by)
  values (v, p_company, p_driver, p_cost_center, p_from, p_to, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'driver_linked', 'client_drivers', v_id::text, jsonb_build_object('company', p_company, 'driver', p_driver));
  return v_id;
end $$;

create or replace function public.end_client_driver(p_id uuid, p_to date) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('corporate', 'operate');
begin
  update public.client_drivers set valid_to = p_to where id = p_id and organization_id = v and (valid_to is null or valid_to > p_to);
  if not found then raise exception 'Autorização não encontrada ou já encerrada.' using errcode = 'P0002'; end if;
  perform public.log_action(v, 'driver_ended', 'client_drivers', p_id::text, jsonb_build_object('to', p_to));
end $$;

-- ============================================================================
-- 4. Ocupação por horário
-- ============================================================================
create or replace function public.safe_time(p text, p_default time) returns time language plpgsql immutable set search_path = '' as $$
begin return coalesce(nullif(trim(p), '')::time, p_default); exception when others then return p_default; end $$;

/** Dia + hora local da unidade → instante. Sem hora: início do dia; fim sem hora = fim daquele dia (diária antiga). */
create or replace function public.local_at(p_day date, p_time text, p_tz text, p_end boolean) returns timestamptz language sql stable set search_path = '' as $$
  select case when p_day is null then 'infinity'::timestamptz
              when p_end and nullif(trim(coalesce(p_time, '')), '') is null then ((p_day + 1)::timestamp at time zone p_tz)
              else ((p_day + public.safe_time(p_time, '00:00')) at time zone p_tz) end;
$$;

create table if not exists public.vehicle_transfers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id text not null references public.vehicles(id) on delete cascade,
  from_unit uuid not null references public.units(id),
  to_unit uuid not null references public.units(id),
  status text not null default 'scheduled' check (status in ('scheduled', 'in_transit', 'arrived', 'cancelled')),
  leave_at timestamptz not null,
  arrive_at timestamptz not null,
  left_at timestamptz, arrived_at timestamptz, arrived_unit uuid references public.units(id),
  km_out integer, km_in integer, note text,
  created_by uuid, created_at timestamptz not null default now(),
  check (arrive_at > leave_at), check (from_unit <> to_unit)
);
create unique index if not exists vehicle_transfers_one_open_idx on public.vehicle_transfers (vehicle_id) where status = 'in_transit';
select public.secure_module_table('vehicle_transfers', 'branches');

/** Retenção curta de vaga durante a cotação. Expirada não ocupa. */
create table if not exists public.vehicle_holds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id text not null references public.vehicles(id) on delete cascade,
  quote_id uuid,
  start_at timestamptz not null, end_at timestamptz not null, prep_minutes integer not null default 0,
  expires_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'released', 'converted')),
  created_at timestamptz not null default now(), check (end_at > start_at)
);
create index if not exists vehicle_holds_active_idx on public.vehicle_holds (vehicle_id, start_at) where status = 'active';
select public.secure_module_table('vehicle_holds', 'quotes');

/** Tudo que ocupa a frota no intervalo. busy_until inclui o preparo. Intervalos: início incluso, fim exclusivo. */
create or replace function public.vehicle_occupancy(p_org uuid, p_from timestamptz, p_to timestamptz, p_vehicle text default null)
returns table (vehicle_id text, kind text, ref_id text, start_at timestamptz, end_at timestamptz, busy_until timestamptz, client_id text, unit_id uuid, note text)
language sql stable security definer set search_path = '' as $$
  with base as (
    select r.vehicle_id, 'rental'::text kind, r.id ref_id, public.local_at(r.start_date, r.start_time, public.unit_tz(p_org, r.unit_id), false) start_at,
           -- Atrasado continua com o cliente: ocupa até agora, no mínimo.
           case when r.end_date is null then 'infinity'::timestamptz
                when r.status in ('active', 'late') then greatest(public.local_at(r.end_date, r.end_time, public.unit_tz(p_org, coalesce(r.return_unit_id, r.unit_id)), true), now())
                else public.local_at(r.end_date, r.end_time, public.unit_tz(p_org, coalesce(r.return_unit_id, r.unit_id)), true) end end_at,
           coalesce(r.prep_minutes, u.prep_minutes, public.org_module_setting(p_org, 'scheduling', 'prepMinutes', '0')::int) prep, r.client_id, r.unit_id, null::text note
      from public.rentals r left join public.units u on u.id = coalesce(r.return_unit_id, r.unit_id)
     where r.organization_id = p_org and r.status in ('active', 'late', 'pending') and (p_vehicle is null or r.vehicle_id = p_vehicle)
    union all
    select r.vehicle_id, 'reservation', r.id, public.local_at(r.start_date, r.start_time, public.unit_tz(p_org, r.unit_id), false), public.local_at(r.end_date, r.end_time, public.unit_tz(p_org, coalesce(r.return_unit_id, r.unit_id)), true),
           coalesce(r.prep_minutes, u.prep_minutes, public.org_module_setting(p_org, 'scheduling', 'prepMinutes', '0')::int), r.client_id, r.unit_id, null
      from public.reservations r left join public.units u on u.id = coalesce(r.return_unit_id, r.unit_id)
     where r.organization_id = p_org and r.status in ('pending', 'confirmed') and (p_vehicle is null or r.vehicle_id = p_vehicle)
    union all
    select m.vehicle_id, 'maintenance', m.id, m.block_from, coalesce(m.block_to, m.block_from + interval '1 day'), 0, null, null, m.description
      from public.maintenance m where m.organization_id = p_org and m.block_status = 'approved' and m.block_from is not null and m.status <> 'done' and (p_vehicle is null or m.vehicle_id = p_vehicle)
    union all
    select t.vehicle_id, 'transfer', t.id::text, coalesce(t.left_at, t.leave_at), case when t.status = 'in_transit' then greatest(t.arrive_at, now()) else t.arrive_at end, 0, null, t.to_unit, t.note
      from public.vehicle_transfers t where t.organization_id = p_org and t.status in ('scheduled', 'in_transit') and (p_vehicle is null or t.vehicle_id = p_vehicle)
    union all
    select h.vehicle_id, 'hold', h.id::text, h.start_at, h.end_at, h.prep_minutes, null, null, null
      from public.vehicle_holds h where h.organization_id = p_org and h.status = 'active' and h.expires_at > now() and (p_vehicle is null or h.vehicle_id = p_vehicle)
  )
  select b.vehicle_id, b.kind, b.ref_id, b.start_at, b.end_at, case when b.end_at = 'infinity' then b.end_at else b.end_at + make_interval(mins => b.prep) end, b.client_id, b.unit_id, b.note
  from base b where b.start_at < p_to and (b.end_at = 'infinity' or b.end_at + make_interval(mins => b.prep) > p_from);
$$;

/** Reserva o direito de gravar na agenda do veículo e lança se houver conflito. A trava vale até o fim da transação. */
create or replace function public.assert_vehicle_free(p_org uuid, p_vehicle text, p_from timestamptz, p_to timestamptz, p_prep integer, p_ignore_kind text default null, p_ignore_id text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  if p_to <= p_from then raise exception 'O fim precisa ser depois do início.' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('agenda:' || p_vehicle, 0));
  select * into c from public.vehicle_occupancy(p_org, p_from, case when p_to = 'infinity' then p_to else p_to + make_interval(mins => greatest(coalesce(p_prep, 0), 0)) end, p_vehicle) o
   where not (o.kind = coalesce(p_ignore_kind, '') and o.ref_id = coalesce(p_ignore_id, '')) order by o.start_at limit 1;
  if found then
    raise exception 'Veículo ocupado de % até %.', to_char(c.start_at at time zone public.unit_tz(p_org, null), 'DD/MM HH24:MI'),
      case when c.busy_until = 'infinity' then 'data em aberto' else to_char(c.busy_until at time zone public.unit_tz(p_org, null), 'DD/MM HH24:MI') end
      using errcode = '23P01', detail = c.kind || ':' || c.ref_id;
  end if;
end $$;

/** Com a agenda ligada, nenhum caminho (painel, app, WhatsApp, site) grava sobre outro período. */
create or replace function public.schedule_guard() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_live boolean; v_prep integer; v_tz_in text; v_tz_out text; k text := case tg_table_name when 'rentals' then 'rental' else 'reservation' end;
begin
  if tg_table_name = 'reservations' then
    if public.org_module_on(new.organization_id, 'scheduling') then new.hourly := true;
    elsif tg_op = 'INSERT' then new.hourly := false; else new.hourly := old.hourly; end if;
  end if;
  if not public.org_module_on(new.organization_id, 'scheduling') then return new; end if;
  v_live := case tg_table_name when 'rentals' then new.status in ('active', 'late', 'pending') else new.status in ('pending', 'confirmed') end;
  if not v_live then return new; end if;
  if tg_op = 'UPDATE' and new.vehicle_id = old.vehicle_id and new.start_date = old.start_date and new.end_date is not distinct from old.end_date
     and new.start_time is not distinct from old.start_time and new.end_time is not distinct from old.end_time and new.prep_minutes is not distinct from old.prep_minutes
     and new.unit_id is not distinct from old.unit_id
     and (case tg_table_name when 'rentals' then old.status in ('active', 'late', 'pending') else old.status in ('pending', 'confirmed') end) then return new; end if;
  v_tz_in := public.unit_tz(new.organization_id, new.unit_id); v_tz_out := public.unit_tz(new.organization_id, coalesce(new.return_unit_id, new.unit_id));
  v_prep := coalesce(new.prep_minutes, (select prep_minutes from public.units where id = coalesce(new.return_unit_id, new.unit_id)), public.org_module_setting(new.organization_id, 'scheduling', 'prepMinutes', '0')::int);
  -- A locação criada a partir de uma reserva do mesmo cliente ocupa o lugar dela.
  if k = 'rental' and tg_op = 'INSERT' then
    update public.reservations r set status = 'completed' where r.organization_id = new.organization_id and r.vehicle_id = new.vehicle_id and r.client_id = new.client_id and r.status = 'confirmed'
      and r.start_date <= coalesce(new.end_date, 'infinity'::date) and new.start_date <= r.end_date;
  end if;
  perform public.assert_vehicle_free(new.organization_id, new.vehicle_id, public.local_at(new.start_date, new.start_time, v_tz_in, false), public.local_at(new.end_date, new.end_time, v_tz_out, true), v_prep, k, new.id);
  return new;
end $$;
drop trigger if exists zz_schedule_guard on public.rentals;
create trigger zz_schedule_guard before insert or update on public.rentals for each row execute function public.schedule_guard();
drop trigger if exists zz_schedule_guard on public.reservations;
create trigger zz_schedule_guard before insert or update on public.reservations for each row execute function public.schedule_guard();

/** Agenda da tela (dia/semana). */
create or replace function public.schedule_view(p_from timestamptz, p_to timestamptz)
returns table (vehicle_id text, kind text, ref_id text, start_at timestamptz, end_at timestamptz, busy_until timestamptz, client_id text, unit_id uuid, note text)
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.require_module('scheduling', 'read');
begin
  if p_to - p_from > interval '93 days' then raise exception 'Escolha um período de até 3 meses.' using errcode = 'P0001'; end if;
  return query select o.vehicle_id, o.kind, o.ref_id, o.start_at, nullif(o.end_at, 'infinity'), nullif(o.busy_until, 'infinity'), o.client_id, o.unit_id, o.note from public.vehicle_occupancy(v, p_from, p_to) o order by o.start_at;
end $$;

/** Veículos livres no horário, para reserva e troca. */
create or replace function public.free_vehicles(p_from timestamptz, p_to timestamptz, p_unit uuid default null, p_prep integer default null) returns table (vehicle_id text)
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.require_module('scheduling', 'read'); v_prep integer := coalesce(p_prep, public.org_module_setting(v, 'scheduling', 'prepMinutes', '0')::int);
begin
  return query select x.id from public.vehicles x where x.organization_id = v and x.status not in ('sold', 'maintenance') and (p_unit is null or x.unit_id = p_unit)
    and not exists (select 1 from public.vehicle_occupancy(v, p_from, p_to + make_interval(mins => v_prep), x.id));
end $$;

-- ============================================================================
-- 5. Posse: quem estava com o carro naquele momento
-- ============================================================================
/** Linhas de posse registradas e, onde não há registro, o período da locação (marcado como estimado). */
create or replace function public.possession_at(p_org uuid, p_vehicle text, p_from timestamptz, p_to timestamptz)
returns table (rental_id text, driver_client_id text, payer_client_id text, from_at timestamptz, to_at timestamptz, exact boolean, source text)
language sql stable security definer set search_path = '' as $$
  select p.rental_id, p.driver_client_id, p.payer_client_id, p.from_at, p.to_at, true, p.source from public.vehicle_possession p
   where p.organization_id = p_org and p.vehicle_id = p_vehicle and p.superseded_at is null and p.from_at < p_to and coalesce(p.to_at, 'infinity') > p_from
  union all
  select r.id, case when c.doc_type = 'cnpj' then null else r.client_id end, coalesce(r.payer_client_id, r.client_id), x.a, nullif(x.b, 'infinity'),
         nullif(r.start_time, '') is not null and (r.end_date is null or nullif(r.end_time, '') is not null), 'rental'
    from public.rentals r join public.clients c on c.id = r.client_id
    cross join lateral (select public.local_at(r.start_date, r.start_time, public.unit_tz(p_org, r.unit_id), false) a, public.local_at(r.end_date, r.end_time, public.unit_tz(p_org, r.unit_id), true) b) x
   where r.organization_id = p_org and r.vehicle_id = p_vehicle and r.status <> 'cancelled' and x.a < p_to and x.b > p_from
     and not exists (select 1 from public.vehicle_possession q where q.rental_id = r.id and q.superseded_at is null)
  order by 4;
$$;

/** Primeira posse da locação, criada só quando algo muda no meio (condutor, troca, devolução com hora). */
create or replace function public.ensure_rental_possession(p_org uuid, p_rental text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; v_tz text;
begin
  if exists (select 1 from public.vehicle_possession where rental_id = p_rental and superseded_at is null) then return; end if;
  select * into r from public.rentals where id = p_rental and organization_id = p_org;
  v_tz := public.unit_tz(p_org, r.unit_id);
  insert into public.vehicle_possession (organization_id, vehicle_id, rental_id, driver_client_id, payer_client_id, from_at, to_at, source, created_by)
  select p_org, r.vehicle_id, r.id, case when c.doc_type = 'cnpj' then null else c.id end, coalesce(r.payer_client_id, r.client_id), public.local_at(r.start_date, r.start_time, v_tz, false),
         case when r.status in ('finished', 'cancelled') then nullif(public.local_at(r.end_date, r.end_time, v_tz, true), 'infinity') end, 'rental', (select auth.uid())
    from public.clients c where c.id = r.client_id;
end $$;

/** Troca o condutor da locação a partir de um instante. A linha anterior é encerrada no mesmo instante. */
create or replace function public.assign_rental_driver(p_rental text, p_driver text, p_at timestamptz, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('corporate', 'operate'); r public.rentals; cur public.vehicle_possession; v_id uuid;
begin
  select * into r from public.rentals where id = p_rental and organization_id = v for update;
  if not found then raise exception 'Locação não encontrada.' using errcode = 'P0002'; end if;
  perform public.assert_org(v, 'clients', p_driver, 'Condutor');
  if exists (select 1 from public.clients where id = p_driver and doc_type = 'cnpj') then raise exception 'O condutor precisa ser uma pessoa.' using errcode = 'P0001'; end if;
  if p_driver <> r.client_id and not exists (select 1 from public.client_drivers d where d.driver_client_id = p_driver and d.company_client_id in (r.client_id, r.payer_client_id)
       and d.valid_from <= (p_at at time zone public.unit_tz(v, r.unit_id))::date and coalesce(d.valid_to, 'infinity') >= (p_at at time zone public.unit_tz(v, r.unit_id))::date) then
    raise exception 'O condutor não está autorizado pela empresa nesta data.' using errcode = 'P0001';
  end if;
  perform public.ensure_rental_possession(v, p_rental);
  select * into cur from public.vehicle_possession where rental_id = p_rental and superseded_at is null and from_at <= p_at and coalesce(to_at, 'infinity') > p_at for update;
  if not found then raise exception 'O horário está fora do período desta locação.' using errcode = 'P0001'; end if;
  if cur.driver_client_id is not distinct from p_driver then return cur.id; end if;
  if cur.from_at = p_at or cur.driver_client_id is null and cur.source = 'rental' and cur.from_at >= p_at - interval '1 minute' then
    update public.vehicle_possession set superseded_at = now() where id = cur.id;
  else
    update public.vehicle_possession set to_at = p_at where id = cur.id;
  end if;
  insert into public.vehicle_possession (organization_id, vehicle_id, rental_id, driver_client_id, payer_client_id, from_at, to_at, source, note, created_by)
  values (v, cur.vehicle_id, p_rental, p_driver, coalesce(r.payer_client_id, r.client_id), p_at, cur.to_at, 'driver_change', p_note, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'rental_driver_assigned', 'rentals', p_rental, jsonb_build_object('driver', p_driver, 'at', p_at));
  return v_id;
end $$;

create or replace function public.set_rental_parties(p_rental text, p_payer text, p_cost_center uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('corporate', 'operate');
begin
  perform public.assert_org(v, 'rentals', p_rental, 'Locação');
  if p_payer is not null then perform public.assert_org(v, 'clients', p_payer, 'Pagador'); end if;
  if p_cost_center is not null then perform public.assert_org(v, 'cost_centers', p_cost_center::text, 'Centro de custo'); end if;
  update public.rentals set payer_client_id = p_payer, cost_center_id = p_cost_center where id = p_rental;
  perform public.log_action(v, 'rental_parties_set', 'rentals', p_rental, jsonb_build_object('payer', p_payer, 'costCenter', p_cost_center));
end $$;

/** App do condutor: só os carros que estão ou estiveram com ele, sem valores nem dados da empresa. */
create or replace function public.my_driver_possessions() returns table (id uuid, vehicle_name text, plate text, from_at timestamptz, to_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, v.name, v.plate, p.from_at, p.to_at from public.vehicle_possession p join public.vehicles v on v.id = p.vehicle_id
   where p.driver_client_id = public.current_client_id() and p.superseded_at is null order by p.from_at desc limit 50;
$$;

-- ============================================================================
-- 6. Transferências entre pátios
-- ============================================================================
create or replace function public.schedule_transfer(p_vehicle text, p_to uuid, p_leave timestamptz, p_arrive timestamptz, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('branches', 'operate'); v_from uuid; v_id uuid;
begin
  perform public.assert_org(v, 'units', p_to::text, 'Unidade');
  select coalesce(x.unit_id, (select id from public.units where organization_id = v and is_default)) into v_from from public.vehicles x where x.id = p_vehicle and x.organization_id = v for update;
  if not found then raise exception 'Veículo não encontrado.' using errcode = 'P0002'; end if;
  if v_from is null then raise exception 'Cadastre a unidade padrão antes de transferir.' using errcode = 'P0001'; end if;
  if v_from = p_to then raise exception 'O veículo já está nesta unidade.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.vehicle_transfers where vehicle_id = p_vehicle and status in ('scheduled', 'in_transit')) then raise exception 'Este veículo já tem transferência em aberto.' using errcode = '23P01'; end if;
  perform public.assert_vehicle_free(v, p_vehicle, p_leave, p_arrive, 0);
  insert into public.vehicle_transfers (organization_id, vehicle_id, from_unit, to_unit, leave_at, arrive_at, note, created_by) values (v, p_vehicle, v_from, p_to, p_leave, p_arrive, p_note, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'transfer_scheduled', 'vehicle_transfers', v_id::text, jsonb_build_object('vehicle', p_vehicle, 'to', p_to));
  return v_id;
end $$;

/** saída → trânsito → chegada. O veículo só muda de pátio na chegada; cancelar só antes da saída. */
create or replace function public.move_transfer(p_id uuid, p_action text, p_km integer default null, p_unit uuid default null) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('branches', 'operate'); t public.vehicle_transfers; v_unit uuid;
begin
  select * into t from public.vehicle_transfers where id = p_id and organization_id = v for update;
  if not found then raise exception 'Transferência não encontrada.' using errcode = 'P0002'; end if;
  if p_action = 'leave' and t.status = 'scheduled' then
    update public.vehicle_transfers set status = 'in_transit', left_at = now(), km_out = p_km where id = p_id;
  elsif p_action = 'arrive' and t.status = 'in_transit' then
    v_unit := coalesce(p_unit, t.to_unit);
    perform public.assert_org(v, 'units', v_unit::text, 'Unidade');
    if p_km is not null and t.km_out is not null and p_km < t.km_out then raise exception 'A quilometragem de chegada é menor que a de saída.' using errcode = 'P0001'; end if;
    update public.vehicle_transfers set status = 'arrived', arrived_at = now(), arrived_unit = v_unit, km_in = p_km where id = p_id;
    update public.vehicles set unit_id = v_unit where id = t.vehicle_id;
  elsif p_action = 'cancel' and t.status = 'scheduled' then
    update public.vehicle_transfers set status = 'cancelled' where id = p_id;
  elsif p_action = 'cancel' then raise exception 'O veículo já saiu: registre a chegada, mesmo que na unidade de origem.' using errcode = 'P0001';
  else raise exception 'Esta etapa não se aplica à transferência.' using errcode = 'P0001';
  end if;
  perform public.log_action(v, 'transfer_' || p_action, 'vehicle_transfers', p_id::text, jsonb_build_object('km', p_km, 'unit', v_unit));
  return (select status from public.vehicle_transfers where id = p_id);
end $$;

-- ============================================================================
-- 7. Permissões
-- ============================================================================
revoke all on function public.unit_tz(uuid, uuid), public.vehicle_occupancy(uuid, timestamptz, timestamptz, text), public.assert_vehicle_free(uuid, text, timestamptz, timestamptz, integer, text, text),
  public.possession_at(uuid, text, timestamptz, timestamptz), public.ensure_rental_possession(uuid, text) from public, anon, authenticated;
grant execute on function public.unit_tz(uuid, uuid), public.vehicle_occupancy(uuid, timestamptz, timestamptz, text), public.assert_vehicle_free(uuid, text, timestamptz, timestamptz, integer, text, text),
  public.possession_at(uuid, text, timestamptz, timestamptz), public.ensure_rental_possession(uuid, text) to service_role;
revoke all on function public.save_unit(uuid, jsonb), public.save_cost_center(uuid, jsonb), public.save_client_contact(text, jsonb), public.link_client_driver(text, text, date, date, uuid), public.end_client_driver(uuid, date),
  public.schedule_view(timestamptz, timestamptz), public.free_vehicles(timestamptz, timestamptz, uuid, integer), public.assign_rental_driver(text, text, timestamptz, text), public.set_rental_parties(text, text, uuid),
  public.my_driver_possessions(), public.schedule_transfer(text, uuid, timestamptz, timestamptz, text), public.move_transfer(uuid, text, integer, uuid) from public, anon;
grant execute on function public.save_unit(uuid, jsonb), public.save_cost_center(uuid, jsonb), public.save_client_contact(text, jsonb), public.link_client_driver(text, text, date, date, uuid), public.end_client_driver(uuid, date),
  public.schedule_view(timestamptz, timestamptz), public.free_vehicles(timestamptz, timestamptz, uuid, integer), public.assign_rental_driver(text, text, timestamptz, text), public.set_rental_parties(text, text, uuid),
  public.my_driver_possessions(), public.schedule_transfer(text, uuid, timestamptz, timestamptz, text), public.move_transfer(uuid, text, integer, uuid) to authenticated;

-- ============================================================================
-- 8. Baixa por função do banco respeita pagamentos parciais anteriores (item 04)
-- ============================================================================
create or replace function public.settle_rental_receipt(p_org uuid, p_rental text, p_receipt text, p_amount numeric, p_method text, p_by text, p_paid_at date)
returns text language plpgsql security definer set search_path = '' as $settle$
declare r public.rentals; idx int; rec jsonb; v_cash jsonb;
begin
  if p_amount is null or p_amount <= 0 then return 'invalid'; end if;
  select * into r from public.rentals where id = p_rental and organization_id = p_org for update;
  if not found then return 'not_found'; end if;
  select i - 1, e into idx, rec from jsonb_array_elements(r.receipts) with ordinality as x(e, i) where e->>'id' = p_receipt;
  if idx is null then return 'not_found'; end if;
  if coalesce((rec->>'paid')::boolean, false) then return 'already'; end if;
  if coalesce((rec->>'cancelled')::boolean, false) then return 'cancelled'; end if;
  v_cash := rec->'cash';
  if jsonb_typeof(v_cash) = 'array' and jsonb_array_length(v_cash) > 0 then
    v_cash := v_cash || jsonb_build_object('id', gen_random_uuid(), 'at', p_paid_at, 'amount', p_amount, 'kind', 'payment', 'method', p_method);
    rec := rec || jsonb_build_object('cash', v_cash);
    p_amount := (select sum((x->>'amount')::numeric) from jsonb_array_elements(v_cash) x);
  end if;
  update public.rentals set receipts = jsonb_set(receipts, array[idx::text],
    rec || jsonb_build_object('paid', true, 'paidAt', p_paid_at, 'amountPaid', p_amount, 'paymentMethod', p_method, 'settledBy', p_by)),
    updated_at = now()
   where id = p_rental and organization_id = p_org;
  return 'settled';
end $settle$;
