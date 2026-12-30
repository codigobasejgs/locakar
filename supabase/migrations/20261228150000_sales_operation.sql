-- Itens 07 (importação), 08 (cotação e reserva pelo site), 11 (troca e extensão) e 12 (caução).
-- Aditiva; tudo depende de módulo ligado. Reversão: desligar os módulos (nenhuma tabela antiga perde dado).

-- ============================================================================
-- 07. Importação com proveniência por linha e desfazer por lote
-- ============================================================================
create table if not exists public.import_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('vehicles', 'clients', 'rentals', 'balances')),
  file_name text not null, file_hash text not null check (length(file_hash) = 64),
  status text not null default 'applied' check (status in ('applied', 'reverted', 'partially_reverted')),
  created_count integer not null default 0, skipped_count integer not null default 0, error_count integer not null default 0,
  created_by uuid, created_at timestamptz not null default now(), reverted_at timestamptz
);
-- O mesmo arquivo não entra duas vezes; depois de desfeito, pode ser importado de novo.
create unique index if not exists import_batches_file_idx on public.import_batches (organization_id, kind, file_hash) where status = 'applied';
create table if not exists public.import_rows (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  batch_id uuid not null references public.import_batches(id) on delete cascade,
  line integer not null, result text not null check (result in ('created', 'duplicate', 'error', 'reverted', 'kept')),
  entity_id text, entity_version timestamptz, message text
);
create index if not exists import_rows_batch_idx on public.import_rows (batch_id, line);
select public.secure_module_table(t, 'importer') from unnest(array['import_batches', 'import_rows']) t;

/** Importa linhas já conferidas na prévia. Cada linha é independente: erro em uma não desfaz as outras. */
create or replace function public.apply_import(p_kind text, p_file text, p_hash text, p_rows jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('importer', 'settings'); b uuid; r jsonb; n integer; v_id text; v_ver timestamptz; v_client text; v_vehicle text; c integer := 0; d integer := 0; e integer := 0; v_doc text;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 2000 then raise exception 'Envie de 1 a 2.000 linhas por vez.' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('import:' || v::text, 0));
  select id into b from public.import_batches where organization_id = v and kind = p_kind and file_hash = p_hash and status = 'applied';
  if b is not null then return b; end if;
  insert into public.import_batches (organization_id, kind, file_name, file_hash, created_by) values (v, p_kind, left(p_file, 200), p_hash, (select auth.uid())) returning id into b;
  for r, n in select value, ordinality from jsonb_array_elements(p_rows) with ordinality loop
    n := coalesce((r->>'line')::int, n); v_id := null;
    begin
      if p_kind = 'vehicles' then
        if upper(coalesce(r->>'plate', '')) !~ '^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$' then raise exception 'Placa inválida.'; end if;
        if length(trim(coalesce(r->>'name', ''))) < 2 then raise exception 'Informe o nome do veículo.'; end if;
        if coalesce(r->>'year', '') !~ '^(19|20)[0-9]{2}$' then raise exception 'Ano inválido ou vazio.'; end if;
        select id into v_id from public.vehicles where organization_id = v and upper(plate) = upper(r->>'plate');
        if v_id is not null then d := d + 1; insert into public.import_rows (organization_id, batch_id, line, result, entity_id, message) values (v, b, n, 'duplicate', v_id, 'Placa já cadastrada.'); continue; end if;
        insert into public.vehicles (organization_id, id, name, brand, model, year, image, category, transmission, fuel, seats, plate, daily_rate, weekly_rate, odometer, purchase_value, purchase_date, renavam, chassis, color)
        values (v, gen_random_uuid()::text, r->>'name', coalesce(nullif(r->>'brand', ''), '—'), coalesce(nullif(r->>'model', ''), r->>'name'), (r->>'year')::int, '', coalesce(nullif(r->>'category', ''), 'Outros'), coalesce(nullif(r->>'transmission', ''), 'Manual'),
                coalesce(nullif(r->>'fuel', ''), 'Flex'), coalesce((r->>'seats')::int, 5), upper(r->>'plate'), (r->>'dailyRate')::numeric, (r->>'weeklyRate')::numeric, coalesce((r->>'odometer')::int, 0), (r->>'purchaseValue')::numeric, (r->>'purchaseDate')::date, r->>'renavam', r->>'chassis', r->>'color')
        returning id, updated_at into v_id, v_ver;
      elsif p_kind = 'clients' then
        v_doc := public.doc_norm(r->>'document');
        if v_doc !~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$' then raise exception 'CPF ou CNPJ inválido ou vazio.'; end if;
        if length(trim(coalesce(r->>'name', ''))) < 2 then raise exception 'Informe o nome do cliente.'; end if;
        select id into v_id from public.clients where organization_id = v and public.doc_norm(cpf) = v_doc limit 1;
        if v_id is not null then d := d + 1; insert into public.import_rows (organization_id, batch_id, line, result, entity_id, message) values (v, b, n, 'duplicate', v_id, 'Documento já cadastrado.'); continue; end if;
        insert into public.clients (organization_id, id, name, phone, cpf, doc_type, email, cep, street, number, neighborhood, city, state, cnh_number, cnh_expiry, notes, registered_at)
        values (v, gen_random_uuid()::text, r->>'name', coalesce(r->>'phone', ''), r->>'document', case when length(v_doc) = 14 then 'cnpj' else 'cpf' end, lower(nullif(r->>'email', '')), r->>'cep', r->>'street', r->>'number', r->>'neighborhood', r->>'city', upper(nullif(r->>'state', '')),
                r->>'cnhNumber', (r->>'cnhExpiry')::date, r->>'notes', public.sp_today()) returning id, updated_at into v_id, v_ver;
      elsif p_kind = 'rentals' then
        select id into v_client from public.clients where organization_id = v and public.doc_norm(cpf) = public.doc_norm(r->>'document') limit 1;
        select id into v_vehicle from public.vehicles where organization_id = v and upper(plate) = upper(r->>'plate') limit 1;
        if (r->>'startDate') is null or coalesce((r->>'amount')::numeric, 0) <= 0 then raise exception 'Informe a data de início e o valor.'; end if;
        if v_client is null then raise exception 'Cliente não encontrado: importe os clientes antes.'; end if;
        if v_vehicle is null then raise exception 'Veículo não encontrado: importe os veículos antes.'; end if;
        select id into v_id from public.rentals where organization_id = v and client_id = v_client and vehicle_id = v_vehicle and start_date = (r->>'startDate')::date limit 1;
        if v_id is not null then d := d + 1; insert into public.import_rows (organization_id, batch_id, line, result, entity_id, message) values (v, b, n, 'duplicate', v_id, 'Locação já cadastrada.'); continue; end if;
        if exists (select 1 from public.rentals where organization_id = v and vehicle_id = v_vehicle and status in ('active', 'late')) and coalesce(r->>'status', 'active') = 'active' then raise exception 'O veículo já tem locação em andamento.'; end if;
        insert into public.rentals (organization_id, id, client_id, vehicle_id, contract_type, start_date, end_date, weekly_rate, deposit, km_start, status, billing, receipts, notes)
        values (v, gen_random_uuid()::text, v_client, v_vehicle, coalesce(nullif(r->>'contractType', ''), 'Semanal'), (r->>'startDate')::date, (r->>'endDate')::date, (r->>'amount')::numeric, (r->>'deposit')::numeric, (r->>'kmStart')::int, coalesce(nullif(r->>'status', ''), 'active'), r->'billing', '[]'::jsonb, 'Importada')
        returning id, updated_at into v_id, v_ver;
      else
        -- Saldo em aberto trazido do sistema anterior: vira uma parcela identificada na locação do cliente.
        select t.id into v_id from public.rentals t join public.clients k on k.id = t.client_id where t.organization_id = v and public.doc_norm(k.cpf) = public.doc_norm(r->>'document') and t.status <> 'cancelled' order by (t.status in ('active', 'late')) desc, t.start_date desc limit 1;
        if v_id is null then raise exception 'Nenhuma locação deste cliente para receber o saldo.'; end if;
        if (r->>'amount')::numeric <= 0 then raise exception 'O saldo precisa ser maior que zero.'; end if;
        if exists (select 1 from public.rentals t, jsonb_array_elements(t.receipts) x where t.id = v_id and x->>'description' = 'Saldo anterior' and x->>'dueDate' = r->>'dueDate' and (x->>'amount')::numeric = (r->>'amount')::numeric) then
          d := d + 1; insert into public.import_rows (organization_id, batch_id, line, result, entity_id, message) values (v, b, n, 'duplicate', v_id, 'Saldo já lançado.'); continue;
        end if;
        update public.rentals set receipts = receipts || jsonb_build_array(jsonb_build_object('id', 'imp-' || b || '-' || n, 'dueDate', (r->>'dueDate')::date, 'amount', (r->>'amount')::numeric, 'paid', false, 'description', 'Saldo anterior')) where id = v_id;
        v_ver := null;
      end if;
      c := c + 1;
      insert into public.import_rows (organization_id, batch_id, line, result, entity_id, entity_version) values (v, b, n, 'created', v_id, v_ver);
    exception when others then
      e := e + 1;
      insert into public.import_rows (organization_id, batch_id, line, result, message) values (v, b, n, 'error', left(sqlerrm, 300));
    end;
  end loop;
  update public.import_batches set created_count = c, skipped_count = d, error_count = e where id = b;
  perform public.log_action(v, 'import_applied', 'import_batches', b::text, jsonb_build_object('kind', p_kind, 'created', c, 'duplicates', d, 'errors', e));
  return b;
end $$;

/** Desfaz só o que o lote criou e ninguém alterou depois. O resto fica e é listado com o motivo. */
create or replace function public.revert_import(p_batch uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('importer', 'settings'); b public.import_batches; r record; v_kept integer := 0; v_gone integer := 0; ok boolean;
begin
  select * into b from public.import_batches where id = p_batch and organization_id = v for update;
  if not found then raise exception 'Lote não encontrado.' using errcode = 'P0002'; end if;
  if b.status <> 'applied' then raise exception 'Este lote já foi desfeito.' using errcode = 'P0001'; end if;
  for r in select * from public.import_rows where batch_id = p_batch and result = 'created' order by line desc loop
    ok := false;
    begin
      if b.kind = 'vehicles' then delete from public.vehicles where id = r.entity_id and organization_id = v and updated_at = r.entity_version; ok := found;
      elsif b.kind = 'clients' then delete from public.clients where id = r.entity_id and organization_id = v and updated_at = r.entity_version; ok := found;
      elsif b.kind = 'rentals' then
        -- Só a locação intocada: sem parcela, contrato ou movimento posterior.
        if exists (select 1 from public.rentals where id = r.entity_id and organization_id = v and updated_at = r.entity_version) then
          delete from public.rentals where id = r.entity_id and organization_id = v; ok := found;
        end if;
      else
        update public.rentals t set receipts = (select coalesce(jsonb_agg(x order by o), '[]') from jsonb_array_elements(t.receipts) with ordinality y(x, o) where x->>'id' <> 'imp-' || p_batch || '-' || r.line)
         where t.id = r.entity_id and t.organization_id = v and exists (select 1 from jsonb_array_elements(t.receipts) x where x->>'id' = 'imp-' || p_batch || '-' || r.line and coalesce((x->>'paid')::boolean, false) = false and x->'cash' is null);
        ok := found;
      end if;
    exception when foreign_key_violation or restrict_violation or raise_exception then ok := false;
    end;
    if ok then v_gone := v_gone + 1; else v_kept := v_kept + 1; end if;
    update public.import_rows set result = case when ok then 'reverted' else 'kept' end, message = case when ok then null else 'Alterado ou usado depois da importação: mantido.' end where id = r.id;
  end loop;
  update public.import_batches set status = case when v_kept = 0 then 'reverted' else 'partially_reverted' end, reverted_at = now() where id = p_batch;
  perform public.log_action(v, 'import_reverted', 'import_batches', p_batch::text, jsonb_build_object('reverted', v_gone, 'kept', v_kept));
  return jsonb_build_object('reverted', v_gone, 'kept', v_kept);
end $$;

-- ============================================================================
-- 08. Grupos, tarifas, cotação, retenção de vaga e reserva
-- ============================================================================
create table if not exists public.vehicle_groups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(name) between 2 and 60), description text, image text,
  -- Padrão: preço sob consulta. Só aparece valor no site quando a locadora publica a tarifa.
  price_on_request boolean not null default true,
  active boolean not null default true, sort integer not null default 0, created_at timestamptz not null default now()
);
create unique index if not exists vehicle_groups_name_idx on public.vehicle_groups (organization_id, lower(name));
alter table public.vehicles add column if not exists group_id uuid references public.vehicle_groups(id) on delete set null;
create table if not exists public.rate_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  group_id uuid not null references public.vehicle_groups(id) on delete cascade,
  unit_id uuid references public.units(id) on delete cascade,
  min_days integer not null default 1 check (min_days >= 1),
  daily_cents integer not null check (daily_cents > 0),
  km_per_day integer check (km_per_day > 0), extra_km_cents integer check (extra_km_cents >= 0),
  valid_from date, valid_to date, active boolean not null default true, created_at timestamptz not null default now(),
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);
create table if not exists public.rate_extras (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(name) between 2 and 80), kind text not null default 'extra' check (kind in ('protection', 'extra')),
  charge text not null default 'per_day' check (charge in ('per_day', 'once')), cents integer not null check (cents >= 0),
  description text, active boolean not null default true, created_at timestamptz not null default now()
);
create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  number integer not null,
  token text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  -- requested: pediu preço · sent: proposta com preço · awaiting_deposit: aceita, vaga retida, falta o sinal
  -- accepted: aceita, equipe confirma · confirmed: virou reserva · review: precisa de decisão da equipe
  status text not null default 'requested' check (status in ('requested', 'sent', 'awaiting_deposit', 'accepted', 'confirmed', 'review', 'declined', 'cancelled')),
  source text not null default 'site' check (source in ('site', 'staff', 'whatsapp')),
  customer_name text not null, customer_doc text, customer_phone text not null, customer_email text,
  group_id uuid not null references public.vehicle_groups(id), unit_id uuid references public.units(id), return_unit_id uuid references public.units(id),
  start_at timestamptz not null, end_at timestamptz not null, extras uuid[] not null default '{}', message text,
  version integer not null default 0, price jsonb, deposit_cents integer not null default 0 check (deposit_cents >= 0), expires_at timestamptz,
  accepted_version integer, accepted_snapshot jsonb, accepted_hash text, accepted_at timestamptz, accepted_ip text,
  hold_id uuid references public.vehicle_holds(id) on delete set null, reservation_id text, deposit_paid_cents integer, deposit_ref text, review_reason text,
  created_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (end_at > start_at), unique (organization_id, number)
);
create unique index if not exists quotes_deposit_ref_idx on public.quotes (organization_id, deposit_ref) where deposit_ref is not null;
create table if not exists public.quote_versions (
  quote_id uuid not null references public.quotes(id) on delete cascade, version integer not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  snapshot jsonb not null, expires_at timestamptz not null, created_by uuid, created_at timestamptz not null default now(), primary key (quote_id, version)
);
select public.secure_module_table(t, 'quotes') from unnest(array['vehicle_groups', 'rate_rules', 'rate_extras', 'quotes', 'quote_versions']) t;
drop trigger if exists set_updated_at on public.quotes;
create trigger set_updated_at before update on public.quotes for each row execute function public.set_updated_at();

/** Proposta aceita é imutável: mudar tarifa, grupo ou texto depois não altera o que o cliente aceitou. */
create or replace function public.quote_accept_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.accepted_snapshot is not null and (new.accepted_snapshot, new.accepted_hash, new.accepted_version, new.accepted_at) is distinct from (old.accepted_snapshot, old.accepted_hash, old.accepted_version, old.accepted_at) then
    raise exception 'A proposta aceita não pode ser alterada.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists quote_accept_guard on public.quotes;
create trigger quote_accept_guard before update on public.quotes for each row execute function public.quote_accept_guard();
drop trigger if exists quote_versions_guard on public.quote_versions;
create or replace function public.immutable_row() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'Este registro é histórico e não pode ser alterado.' using errcode = 'P0001'; end $$;
create trigger quote_versions_guard before update on public.quote_versions for each row execute function public.immutable_row();

create or replace function public.quote_price(p_org uuid, p_group uuid, p_unit uuid, p_from timestamptz, p_to timestamptz, p_extras uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_days integer := greatest(1, ceil(extract(epoch from (p_to - p_from)) / 86400)::int); g public.vehicle_groups; r public.rate_rules; v_day date := (p_from at time zone public.unit_tz(p_org, p_unit))::date; x jsonb; v_extra bigint;
begin
  select * into g from public.vehicle_groups where id = p_group and organization_id = p_org and active;
  if not found then raise exception 'Grupo de veículos indisponível.' using errcode = 'P0002'; end if;
  select * into r from public.rate_rules t where t.organization_id = p_org and t.group_id = p_group and t.active and t.min_days <= v_days and (t.unit_id is null or t.unit_id = p_unit)
     and coalesce(t.valid_from, '-infinity'::date) <= v_day and coalesce(t.valid_to, 'infinity'::date) >= v_day order by (t.unit_id is not null) desc, t.min_days desc, t.created_at desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind, 'charge', e.charge, 'cents', e.cents, 'total', e.cents::bigint * case when e.charge = 'per_day' then v_days else 1 end) order by e.name), '[]'),
         coalesce(sum(e.cents::bigint * case when e.charge = 'per_day' then v_days else 1 end), 0) into x, v_extra
    from public.rate_extras e where e.organization_id = p_org and e.active and e.id = any (coalesce(p_extras, '{}'));
  return jsonb_build_object('groupId', g.id, 'group', g.name, 'days', v_days, 'extras', x, 'startAt', p_from, 'endAt', p_to, 'unitId', p_unit,
    'onRequest', g.price_on_request or r.id is null, 'ruleId', r.id, 'dailyCents', r.daily_cents, 'kmPerDay', r.km_per_day, 'extraKmCents', r.extra_km_cents,
    'baseCents', r.daily_cents::bigint * v_days, 'extrasCents', v_extra, 'totalCents', r.daily_cents::bigint * v_days + v_extra);
end $$;

/** Vitrine: só o que é público. Nada de placa, quantidade em estoque ou regra interna. */
create or replace function public.public_quote_options(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'image', g.image,
        'fromCents', case when g.price_on_request then null else (select min(r.daily_cents) from public.rate_rules r where r.group_id = g.id and r.active and coalesce(r.valid_to, 'infinity') >= public.sp_today()) end) order by g.sort, g.name) from public.vehicle_groups g where g.organization_id = o.id and g.active), '[]'),
    'units', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'city', u.city, 'state', u.state, 'hours', u.hours, 'timezone', u.timezone) order by u.is_default desc, u.name) from public.units u where u.organization_id = o.id and u.active), '[]'),
    'extras', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind, 'charge', e.charge, 'description', e.description, 'cents', case when exists (select 1 from public.vehicle_groups g where g.organization_id = o.id and g.active and not g.price_on_request) then e.cents end) order by e.kind desc, e.name) from public.rate_extras e where e.organization_id = o.id and e.active), '[]'))
  from public.organizations o where o.slug = lower(p_slug) and o.status in ('active', 'trial', 'past_due') and public.org_module_on(o.id, 'quotes');
$$;

create or replace function public.assert_unit_open(p_org uuid, p_unit uuid, p_at timestamptz, p_what text) returns void language plpgsql stable security definer set search_path = '' as $$
declare u public.units; h jsonb; l timestamp;
begin
  if p_unit is null then return; end if;
  select * into u from public.units where id = p_unit and organization_id = p_org and active;
  if not found then raise exception 'Unidade indisponível.' using errcode = 'P0002'; end if;
  if u.hours = '{}'::jsonb then return; end if;
  l := p_at at time zone u.timezone; h := u.hours -> extract(dow from l)::int::text;
  if h is null or l::time < (h->>0)::time or l::time > (h->>1)::time then raise exception 'A unidade % está fechada no horário de %.', u.name, p_what using errcode = 'P0001'; end if;
end $$;

/** Pedido vindo do site (chamado pelo servidor, com limite por IP) ou da equipe. Com tarifa publicada já sai com preço. */
create or replace function public.create_quote(p_org uuid, p jsonb, p_source text default 'site', p_actor uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; pr jsonb; v_from timestamptz := (p->>'startAt')::timestamptz; v_to timestamptz := (p->>'endAt')::timestamptz; v_unit uuid := nullif(p->>'unitId', '')::uuid; v_back uuid := nullif(p->>'returnUnitId', '')::uuid; v_ex uuid[]; v_priced boolean; v_exp timestamptz;
begin
  if not public.org_module_on(p_org, 'quotes') then raise exception 'Cotação indisponível.' using errcode = '42501'; end if;
  if length(trim(coalesce(p->>'name', ''))) < 3 or length(regexp_replace(coalesce(p->>'phone', ''), '\D', '', 'g')) < 10 then raise exception 'Informe nome e telefone.' using errcode = 'P0001'; end if;
  if v_from is null or v_to is null or v_to <= v_from then raise exception 'Confira as datas de retirada e devolução.' using errcode = 'P0001'; end if;
  if v_from < now() - interval '5 minutes' then raise exception 'A retirada precisa ser no futuro.' using errcode = 'P0001'; end if;
  if v_to - v_from > interval '366 days' then raise exception 'Para períodos acima de um ano, fale com a locadora.' using errcode = 'P0001'; end if;
  perform public.assert_unit_open(p_org, v_unit, v_from, 'retirada');
  perform public.assert_unit_open(p_org, coalesce(v_back, v_unit), v_to, 'devolução');
  select coalesce(array_agg(x::uuid), '{}') into v_ex from jsonb_array_elements_text(coalesce(p->'extras', '[]')) x;
  pr := public.quote_price(p_org, (p->>'groupId')::uuid, v_unit, v_from, v_to, v_ex);
  v_priced := not (pr->>'onRequest')::boolean;
  v_exp := now() + make_interval(hours => public.org_module_setting(p_org, 'quotes', 'validHours', '48')::int);
  perform pg_advisory_xact_lock(hashtextextended('quote-number:' || p_org::text, 0));
  insert into public.quotes (organization_id, number, status, source, customer_name, customer_doc, customer_phone, customer_email, group_id, unit_id, return_unit_id, start_at, end_at, extras, message, version, price, deposit_cents, expires_at, created_by)
  values (p_org, coalesce((select max(number) from public.quotes where organization_id = p_org), 0) + 1, case when v_priced then 'sent' else 'requested' end, p_source, left(trim(p->>'name'), 120), nullif(p->>'document', ''), p->>'phone', lower(nullif(p->>'email', '')),
          (p->>'groupId')::uuid, v_unit, v_back, v_from, v_to, v_ex, left(p->>'message', 1000), case when v_priced then 1 else 0 end, case when v_priced then pr end,
          case when v_priced then ((pr->>'totalCents')::bigint * public.org_module_setting(p_org, 'quotes', 'depositPercent', '0')::numeric / 100)::int else 0 end, case when v_priced then v_exp end, p_actor) returning id into v_id;
  if v_priced then insert into public.quote_versions (quote_id, version, organization_id, snapshot, expires_at, created_by) values (v_id, 1, p_org, pr, v_exp, p_actor); end if;
  return v_id;
end $$;

/** Equipe precifica ou refaz a proposta: sempre nova versão. A anterior deixa de poder ser aceita. */
create or replace function public.price_quote(p_id uuid, p_daily_cents integer default null, p_deposit_cents integer default null, p_valid_hours integer default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('quotes', 'operate'); t public.quotes; pr jsonb; v_exp timestamptz;
begin
  select * into t from public.quotes where id = p_id and organization_id = v for update;
  if not found then raise exception 'Cotação não encontrada.' using errcode = 'P0002'; end if;
  if t.status not in ('requested', 'sent') then raise exception 'Esta cotação já foi aceita ou encerrada.' using errcode = 'P0001'; end if;
  pr := public.quote_price(v, t.group_id, t.unit_id, t.start_at, t.end_at, t.extras);
  if p_daily_cents is not null then
    if p_daily_cents <= 0 then raise exception 'Informe uma diária válida.' using errcode = 'P0001'; end if;
    pr := pr || jsonb_build_object('dailyCents', p_daily_cents, 'manual', true, 'baseCents', p_daily_cents::bigint * (pr->>'days')::int, 'totalCents', p_daily_cents::bigint * (pr->>'days')::int + (pr->>'extrasCents')::bigint);
  end if;
  if pr->>'dailyCents' is null then raise exception 'Sem tarifa para este grupo: informe a diária.' using errcode = 'P0001'; end if;
  pr := pr || '{"onRequest": false}'::jsonb;
  v_exp := now() + make_interval(hours => coalesce(p_valid_hours, public.org_module_setting(v, 'quotes', 'validHours', '48')::int));
  update public.quotes set status = 'sent', version = version + 1, price = pr, expires_at = v_exp,
    deposit_cents = coalesce(p_deposit_cents, ((pr->>'totalCents')::bigint * public.org_module_setting(v, 'quotes', 'depositPercent', '0')::numeric / 100)::int) where id = p_id returning * into t;
  insert into public.quote_versions (quote_id, version, organization_id, snapshot, expires_at, created_by) values (p_id, t.version, v, pr, v_exp, (select auth.uid()));
  perform public.log_action(v, 'quote_priced', 'quotes', p_id::text, jsonb_build_object('version', t.version, 'total', pr->'totalCents'));
  return t.version;
end $$;

/** Primeiro veículo livre do grupo, com trava do grupo: duas pessoas não levam o mesmo carro. */
create or replace function public.pick_group_vehicle(p_org uuid, p_group uuid, p_unit uuid, p_from timestamptz, p_to timestamptz, p_prep integer) returns text
language plpgsql security definer set search_path = '' as $$
declare v_id text;
begin
  perform pg_advisory_xact_lock(hashtextextended('grupo:' || p_group::text, 0));
  -- Ocupação da frota lida uma vez só (por carro, 200 carros custavam quase 1 s por aceite).
  with busy as materialized (select distinct o.vehicle_id from public.vehicle_occupancy(p_org, p_from, p_to + make_interval(mins => p_prep)) o)
  select x.id into v_id from public.vehicles x where x.organization_id = p_org and x.group_id = p_group and x.status not in ('sold', 'maintenance') and (p_unit is null or x.unit_id is null or x.unit_id = p_unit)
    and not exists (select 1 from busy b where b.vehicle_id = x.id) order by coalesce(x.odometer, 0), x.id limit 1;
  if v_id is not null then perform public.assert_vehicle_free(p_org, v_id, p_from, p_to, p_prep); end if;
  return v_id;
end $$;

/** Página pública da proposta. Link inválido devolve nulo, sem dizer o motivo. */
create or replace function public.quote_for_token(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('number', q.number, 'status', case when q.status = 'sent' and q.expires_at < now() then 'expired' else q.status end, 'version', q.version, 'price', coalesce(q.accepted_snapshot->'price', q.price), 'depositCents', q.deposit_cents,
    'expiresAt', q.expires_at, 'startAt', q.start_at, 'endAt', q.end_at, 'customerName', split_part(q.customer_name, ' ', 1), 'group', g.name, 'unit', case when u.id is not null then jsonb_build_object('name', u.name, 'address', u.address, 'city', u.city, 'timezone', u.timezone) end,
    'holdUntil', (select h.expires_at from public.vehicle_holds h where h.id = q.hold_id and h.status = 'active' and h.expires_at > now()), 'depositPaid', q.deposit_paid_cents is not null,
    'org', jsonb_build_object('slug', o.slug, 'name', coalesce(o.branding->>'displayName', o.name), 'logo', o.branding->>'logo', 'primary', o.branding->>'primary', 'whatsapp', o.whatsapp))
  from public.quotes q join public.organizations o on o.id = q.organization_id join public.vehicle_groups g on g.id = q.group_id left join public.units u on u.id = q.unit_id
  where length(coalesce(p_token, '')) = 48 and q.token = p_token and public.org_module_on(q.organization_id, 'quotes');
$$;

/** Aceite do cliente: confere validade e versão, retém uma vaga e congela a proposta. Repetir devolve o mesmo estado. */
create or replace function public.accept_quote(p_token text, p_version integer, p_name text, p_doc text, p_ip text) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.quotes; v_vehicle text; v_prep integer; v_hold uuid; s jsonb; v_status text;
begin
  select * into t from public.quotes where length(coalesce(p_token, '')) = 48 and token = p_token for update;
  if not found or not public.org_module_on(t.organization_id, 'quotes') then raise exception 'Proposta não encontrada.' using errcode = 'P0002'; end if;
  if t.accepted_version = p_version and t.status in ('awaiting_deposit', 'accepted', 'confirmed', 'review') then return t.status; end if;
  if t.status <> 'sent' then raise exception 'Esta proposta não está disponível para aceite.' using errcode = 'P0001'; end if;
  if t.version <> p_version then raise exception 'A proposta foi atualizada. Confira os novos valores.' using errcode = 'P0001'; end if;
  if t.expires_at < now() then raise exception 'A proposta venceu. Peça uma nova verificação de preço e disponibilidade.' using errcode = 'P0001'; end if;
  if length(trim(coalesce(p_name, ''))) < 5 or public.doc_norm(p_doc) !~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$' then raise exception 'Informe nome completo e CPF ou CNPJ.' using errcode = 'P0001'; end if;
  v_prep := coalesce((select prep_minutes from public.units where id = coalesce(t.return_unit_id, t.unit_id)), public.org_module_setting(t.organization_id, 'scheduling', 'prepMinutes', '0')::int);
  v_vehicle := public.pick_group_vehicle(t.organization_id, t.group_id, t.unit_id, t.start_at, t.end_at, v_prep);
  s := jsonb_build_object('version', p_version, 'price', t.price, 'depositCents', t.deposit_cents, 'startAt', t.start_at, 'endAt', t.end_at, 'group', (select name from public.vehicle_groups where id = t.group_id), 'name', trim(p_name), 'document', public.doc_norm(p_doc));
  if v_vehicle is null then
    v_status := 'review';
  else
    insert into public.vehicle_holds (organization_id, vehicle_id, quote_id, start_at, end_at, prep_minutes, expires_at) values (t.organization_id, v_vehicle, t.id, t.start_at, t.end_at, v_prep,
      now() + make_interval(mins => case when t.deposit_cents > 0 then public.org_module_setting(t.organization_id, 'quotes', 'holdMinutes', '60')::int else 24 * 60 end)) returning id into v_hold;
    v_status := case when t.deposit_cents > 0 then 'awaiting_deposit' else 'accepted' end;
  end if;
  update public.quotes set status = v_status, review_reason = case when v_vehicle is null then 'Sem veículo livre no grupo no momento do aceite.' end, hold_id = v_hold, accepted_version = p_version, accepted_snapshot = s, accepted_hash = encode(sha256(convert_to(s::text, 'UTF8')), 'hex'),
    accepted_at = now(), accepted_ip = left(p_ip, 64), customer_name = trim(p_name), customer_doc = public.doc_norm(p_doc) where id = t.id;
  insert into public.audit_log (organization_id, actor_type, action, entity, entity_id, details, ip_address) values (t.organization_id, 'client', 'quote_accepted', 'quotes', t.id::text, jsonb_build_object('version', p_version, 'status', v_status), left(p_ip, 64));
  return v_status;
end $$;

/** Vira reserva. Usa a vaga retida; se venceu, procura outra; se não há, vai para decisão da equipe (nunca perde o pagamento). */
create or replace function public.finalize_quote(p_org uuid, p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.quotes; h public.vehicle_holds; v_vehicle text; v_client text; v_res text; tz text;
begin
  select * into t from public.quotes where id = p_id and organization_id = p_org for update;
  if t.status = 'confirmed' then return 'confirmed'; end if;
  if t.accepted_snapshot is null then raise exception 'O cliente ainda não aceitou a proposta.' using errcode = 'P0001'; end if;
  select * into h from public.vehicle_holds where id = t.hold_id and status = 'active' and expires_at > now() for update;
  v_vehicle := h.vehicle_id;
  if v_vehicle is null then v_vehicle := public.pick_group_vehicle(p_org, t.group_id, t.unit_id, t.start_at, t.end_at, coalesce(h.prep_minutes, public.org_module_setting(p_org, 'scheduling', 'prepMinutes', '0')::int)); end if;
  if v_vehicle is null then
    update public.quotes set status = 'review', review_reason = case when t.deposit_paid_cents is not null then 'Sinal recebido, mas não há veículo livre: ofereça outro grupo ou devolva o sinal.' else 'A vaga venceu e não há outro veículo livre.' end where id = p_id;
    return 'review';
  end if;
  update public.vehicle_holds set status = 'converted' where id = t.hold_id and status = 'active';
  select id into v_client from public.clients where organization_id = p_org and public.doc_norm(cpf) = t.customer_doc limit 1;
  if v_client is null then
    insert into public.clients (organization_id, id, name, phone, cpf, doc_type, email, registered_at, notes) values (p_org, gen_random_uuid()::text, t.customer_name, t.customer_phone, t.customer_doc, case when length(t.customer_doc) = 14 then 'cnpj' else 'cpf' end, t.customer_email, public.sp_today(), 'Cadastro criado pela cotação ' || t.number) returning id into v_client;
  end if;
  tz := public.unit_tz(p_org, t.unit_id);
  insert into public.reservations (organization_id, id, client_id, vehicle_id, start_date, start_time, end_date, end_time, status, unit_id, return_unit_id, quote_id, notes)
  values (p_org, gen_random_uuid()::text, v_client, v_vehicle, (t.start_at at time zone tz)::date, to_char(t.start_at at time zone tz, 'HH24:MI'), (t.end_at at time zone public.unit_tz(p_org, coalesce(t.return_unit_id, t.unit_id)))::date, to_char(t.end_at at time zone public.unit_tz(p_org, coalesce(t.return_unit_id, t.unit_id)), 'HH24:MI'), 'confirmed', t.unit_id, t.return_unit_id, t.id, 'Cotação ' || t.number) returning id into v_res;
  update public.quotes set status = 'confirmed', reservation_id = v_res, review_reason = null where id = p_id;
  return 'confirmed';
end $$;

/** Equipe: confirmar, recusar, cancelar, registrar sinal, liberar para nova proposta. */
create or replace function public.quote_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('quotes', case when p_action = 'deposit' then 'finance' else 'operate' end); t public.quotes; s text;
begin
  select * into t from public.quotes where id = p_id and organization_id = v for update;
  if not found then raise exception 'Cotação não encontrada.' using errcode = 'P0002'; end if;
  if p_action = 'deposit' then
    if t.deposit_paid_cents is not null then return t.status; end if;
    if t.status not in ('awaiting_deposit', 'review') then raise exception 'Esta cotação não aguarda sinal.' using errcode = 'P0001'; end if;
    if coalesce((p->>'cents')::int, 0) < t.deposit_cents then raise exception 'O valor recebido é menor que o sinal combinado.' using errcode = 'P0001'; end if;
    update public.quotes set deposit_paid_cents = (p->>'cents')::int, deposit_ref = nullif(p->>'ref', '') where id = p_id;
    s := public.finalize_quote(v, p_id);
  elsif p_action = 'confirm' then
    if t.status = 'awaiting_deposit' then raise exception 'Registre o sinal antes de confirmar.' using errcode = 'P0001'; end if;
    if t.status not in ('accepted', 'review', 'confirmed') then raise exception 'O cliente ainda não aceitou a proposta.' using errcode = 'P0001'; end if;
    s := public.finalize_quote(v, p_id);
  elsif p_action in ('cancel', 'decline') then
    if t.status = 'confirmed' then raise exception 'A reserva já foi criada: cancele pela tela de Reservas.' using errcode = 'P0001'; end if;
    if t.deposit_paid_cents is not null and length(trim(coalesce(p->>'reason', ''))) < 5 then raise exception 'Há sinal recebido: informe como será devolvido.' using errcode = 'P0001'; end if;
    update public.vehicle_holds set status = 'released' where id = t.hold_id and status = 'active';
    s := case p_action when 'cancel' then 'cancelled' else 'declined' end;
    update public.quotes set status = s, review_reason = nullif(p->>'reason', '') where id = p_id;
  else raise exception 'Ação inválida.' using errcode = 'P0001';
  end if;
  perform public.log_action(v, 'quote_' || p_action, 'quotes', p_id::text, p);
  return s;
end $$;

create or replace function public.staff_create_quote(p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('quotes', 'operate'); q uuid;
begin q := public.create_quote(v, p, 'staff', (select auth.uid())); perform public.log_action(v, 'quote_created', 'quotes', q::text); return q; end $$;

create or replace function public.save_vehicle_group(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('quotes', 'operate'); g uuid; x text;
begin
  if p_id is null then insert into public.vehicle_groups (organization_id, name, description, image, price_on_request, sort) values (v, trim(p->>'name'), p->>'description', p->>'image', coalesce((p->>'priceOnRequest')::boolean, true), coalesce((p->>'sort')::int, 0)) returning id into g;
  else
    update public.vehicle_groups set name = trim(p->>'name'), description = p->>'description', image = p->>'image', price_on_request = coalesce((p->>'priceOnRequest')::boolean, price_on_request), active = coalesce((p->>'active')::boolean, active), sort = coalesce((p->>'sort')::int, sort) where id = p_id and organization_id = v returning id into g;
    if g is null then raise exception 'Grupo não encontrado.' using errcode = 'P0002'; end if;
  end if;
  if p ? 'vehicles' then
    update public.vehicles set group_id = null where organization_id = v and group_id = g and not (id in (select jsonb_array_elements_text(p->'vehicles')));
    update public.vehicles set group_id = g where organization_id = v and id in (select jsonb_array_elements_text(p->'vehicles')) and group_id is distinct from g;
  end if;
  perform public.log_action(v, 'group_saved', 'vehicle_groups', g::text, p - 'vehicles');
  return g;
end $$;
create or replace function public.save_rate(p_kind text, p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('quotes', 'finance'); r uuid;
begin
  if p_kind = 'rule' then
    perform public.assert_org(v, 'vehicle_groups', p->>'groupId', 'Grupo');
    if nullif(p->>'unitId', '') is not null then perform public.assert_org(v, 'units', p->>'unitId', 'Unidade'); end if;
    if p_id is null then insert into public.rate_rules (organization_id, group_id, unit_id, min_days, daily_cents, km_per_day, extra_km_cents, valid_from, valid_to)
      values (v, (p->>'groupId')::uuid, nullif(p->>'unitId', '')::uuid, coalesce((p->>'minDays')::int, 1), (p->>'dailyCents')::int, (p->>'kmPerDay')::int, (p->>'extraKmCents')::int, nullif(p->>'validFrom', '')::date, nullif(p->>'validTo', '')::date) returning id into r;
    else update public.rate_rules set active = coalesce((p->>'active')::boolean, active), daily_cents = coalesce((p->>'dailyCents')::int, daily_cents), min_days = coalesce((p->>'minDays')::int, min_days), km_per_day = (p->>'kmPerDay')::int, extra_km_cents = (p->>'extraKmCents')::int, valid_from = nullif(p->>'validFrom', '')::date, valid_to = nullif(p->>'validTo', '')::date where id = p_id and organization_id = v returning id into r; end if;
  else
    if p_id is null then insert into public.rate_extras (organization_id, name, kind, charge, cents, description) values (v, trim(p->>'name'), coalesce(p->>'kind', 'extra'), coalesce(p->>'charge', 'per_day'), (p->>'cents')::int, p->>'description') returning id into r;
    else update public.rate_extras set name = trim(p->>'name'), cents = (p->>'cents')::int, charge = coalesce(p->>'charge', charge), kind = coalesce(p->>'kind', kind), description = p->>'description', active = coalesce((p->>'active')::boolean, active) where id = p_id and organization_id = v returning id into r; end if;
  end if;
  if r is null then raise exception 'Tarifa não encontrada.' using errcode = 'P0002'; end if;
  perform public.log_action(v, 'rate_saved', 'rate_' || p_kind, r::text, p);
  return r;
end $$;

-- ============================================================================
-- 11. Troca de veículo e extensão
-- ============================================================================
create table if not exists public.rental_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text not null references public.rentals(id) on delete cascade,
  kind text not null check (kind in ('swap', 'extension')),
  status text not null default 'proposed' check (status in ('proposed', 'accepted', 'refused', 'applied', 'cancelled')),
  token text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  from_vehicle text not null references public.vehicles(id), to_vehicle text references public.vehicles(id), hold_id uuid references public.vehicle_holds(id) on delete set null,
  new_end_date date, new_end_time text, charge_cents integer not null default 0 check (charge_cents >= 0), reason text not null check (length(reason) >= 5),
  terms text not null check (length(terms) >= 20), terms_hash text not null, before jsonb not null,
  expires_at timestamptz not null, answered_at timestamptz, answered_name text, answered_ip text, applied_at timestamptz,
  km_in integer, km_out integer, created_by uuid, created_at timestamptz not null default now(),
  check ((kind = 'swap' and to_vehicle is not null) or (kind = 'extension' and new_end_date is not null))
);
create unique index if not exists rental_changes_open_idx on public.rental_changes (rental_id) where status in ('proposed', 'accepted');
select public.secure_module_table('rental_changes', 'swaps');

/** Locações que podem atrapalhar o próximo cliente do mesmo carro. */
create or replace function public.schedule_risks(p_hours integer default 72) returns table (rental_id text, vehicle_id text, client_id text, due_at timestamptz, late boolean, next_kind text, next_id text, next_at timestamptz, minutes_free integer)
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.require_module('swaps', 'read'); v_prep integer := public.org_module_setting(v, 'scheduling', 'prepMinutes', '0')::int;
begin
  return query
    with r as (select x.id, x.vehicle_id, x.client_id, public.local_at(x.end_date, x.end_time, public.unit_tz(v, coalesce(x.return_unit_id, x.unit_id)), true) due, coalesce(x.prep_minutes, v_prep) prep from public.rentals x where x.organization_id = v and x.status in ('active', 'late') and x.end_date is not null)
    select r.id, r.vehicle_id, r.client_id, r.due, r.due < now(), n.kind, n.ref_id, n.start_at, (extract(epoch from (n.start_at - greatest(r.due, now()))) / 60)::int - r.prep
      from r left join lateral (select o.kind, o.ref_id, o.start_at from public.vehicle_occupancy(v, least(r.due, now()), greatest(r.due, now()) + make_interval(hours => p_hours), r.vehicle_id) o where o.ref_id <> r.id and o.start_at >= least(r.due, now()) - interval '1 day' order by o.start_at limit 1) n on true
     where r.due < now() + make_interval(hours => p_hours) and (r.due < now() or n.ref_id is not null) order by (n.ref_id is not null) desc, r.due;
end $$;

/** Propõe troca ou extensão. O veículo novo fica retido até a resposta; nada muda na locação ainda. */
create or replace function public.propose_rental_change(p_rental text, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('swaps', 'operate'); r public.rentals; v_kind text := p->>'kind'; tz text; v_to timestamptz; v_hold uuid; v_id uuid; v_prep integer; v_exp timestamptz := now() + make_interval(hours => coalesce((p->>'validHours')::int, 24)); v_terms text := trim(p->>'terms');
begin
  select * into r from public.rentals where id = p_rental and organization_id = v for update;
  if not found then raise exception 'Locação não encontrada.' using errcode = 'P0002'; end if;
  if r.status not in ('active', 'late') then raise exception 'Só locações em andamento podem mudar.' using errcode = 'P0001'; end if;
  tz := public.unit_tz(v, r.unit_id); v_prep := coalesce(r.prep_minutes, public.org_module_setting(v, 'scheduling', 'prepMinutes', '0')::int);
  update public.rental_changes set status = 'cancelled' where rental_id = p_rental and status = 'proposed' and expires_at < now();
  if v_kind = 'swap' then
    perform public.assert_org(v, 'vehicles', p->>'toVehicle', 'Veículo');
    if p->>'toVehicle' = r.vehicle_id then raise exception 'Escolha outro veículo.' using errcode = 'P0001'; end if;
    if exists (select 1 from public.vehicles where id = p->>'toVehicle' and status in ('sold', 'maintenance')) then raise exception 'O veículo escolhido não está disponível.' using errcode = 'P0001'; end if;
    v_to := public.local_at(r.end_date, r.end_time, tz, true);
    if v_to <= now() then v_to := now() + interval '1 day'; end if;
    perform public.assert_vehicle_free(v, p->>'toVehicle', now(), v_to, v_prep);
    insert into public.vehicle_holds (organization_id, vehicle_id, start_at, end_at, prep_minutes, expires_at) values (v, p->>'toVehicle', now(), v_to, v_prep, v_exp) returning id into v_hold;
  elsif v_kind = 'extension' then
    if r.end_date is null then raise exception 'Esta locação não tem data final para estender.' using errcode = 'P0001'; end if;
    v_to := public.local_at((p->>'endDate')::date, p->>'endTime', tz, true);
    if v_to <= public.local_at(r.end_date, r.end_time, tz, true) then raise exception 'A nova devolução precisa ser depois da atual.' using errcode = 'P0001'; end if;
    perform public.assert_vehicle_free(v, r.vehicle_id, public.local_at(r.end_date, r.end_time, tz, true), v_to, v_prep, 'rental', r.id);
  else raise exception 'Tipo de mudança inválido.' using errcode = 'P0001';
  end if;
  insert into public.rental_changes (organization_id, rental_id, kind, from_vehicle, to_vehicle, hold_id, new_end_date, new_end_time, charge_cents, reason, terms, terms_hash, before, expires_at, created_by)
  values (v, p_rental, v_kind, r.vehicle_id, nullif(p->>'toVehicle', ''), v_hold, nullif(p->>'endDate', '')::date, nullif(p->>'endTime', ''), coalesce((p->>'chargeCents')::int, 0), trim(p->>'reason'), v_terms, encode(sha256(convert_to(v_terms, 'UTF8')), 'hex'),
          jsonb_build_object('vehicleId', r.vehicle_id, 'endDate', r.end_date, 'endTime', r.end_time, 'status', r.status), v_exp, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'rental_change_proposed', 'rental_changes', v_id::text, jsonb_build_object('rental', p_rental, 'kind', v_kind));
  return v_id;
exception when unique_violation then raise exception 'Já existe uma mudança em aberto para esta locação.' using errcode = '23P01';
end $$;

create or replace function public.rental_change_for_token(p_token text) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('kind', c.kind, 'status', case when c.status = 'proposed' and c.expires_at < now() then 'expired' else c.status end, 'terms', c.terms, 'hash', c.terms_hash, 'chargeCents', c.charge_cents, 'expiresAt', c.expires_at, 'newEndDate', c.new_end_date, 'newEndTime', c.new_end_time,
    'fromVehicle', a.name, 'toVehicle', b.name, 'customerName', split_part(k.name, ' ', 1), 'org', jsonb_build_object('name', coalesce(o.branding->>'displayName', o.name), 'logo', o.branding->>'logo', 'primary', o.branding->>'primary', 'whatsapp', o.whatsapp))
  from public.rental_changes c join public.rentals r on r.id = c.rental_id join public.clients k on k.id = r.client_id join public.organizations o on o.id = c.organization_id join public.vehicles a on a.id = c.from_vehicle left join public.vehicles b on b.id = c.to_vehicle
  where length(coalesce(p_token, '')) = 48 and c.token = p_token and public.org_module_on(c.organization_id, 'swaps');
$$;

/** Resposta do locatário. Recusar libera o veículo retido e deixa a locação como estava. */
create or replace function public.answer_rental_change(p_token text, p_accept boolean, p_name text, p_ip text) returns text
language plpgsql security definer set search_path = '' as $$
declare c public.rental_changes; s text := case when p_accept then 'accepted' else 'refused' end;
begin
  select * into c from public.rental_changes where length(coalesce(p_token, '')) = 48 and token = p_token for update;
  if not found or not public.org_module_on(c.organization_id, 'swaps') then raise exception 'Proposta não encontrada.' using errcode = 'P0002'; end if;
  if c.status = s or (p_accept and c.status = 'applied') then return c.status; end if;
  if c.status <> 'proposed' then raise exception 'Esta proposta já foi respondida ou encerrada.' using errcode = 'P0001'; end if;
  if c.expires_at < now() then raise exception 'O prazo desta proposta terminou. Fale com a locadora.' using errcode = 'P0001'; end if;
  if length(trim(coalesce(p_name, ''))) < 5 then raise exception 'Informe seu nome completo.' using errcode = 'P0001'; end if;
  if not p_accept then update public.vehicle_holds set status = 'released' where id = c.hold_id and status = 'active'; end if;
  update public.rental_changes set status = s, answered_at = now(), answered_name = trim(p_name), answered_ip = left(p_ip, 64) where id = c.id;
  insert into public.audit_log (organization_id, actor_type, action, entity, entity_id, details, ip_address) values (c.organization_id, 'client', 'rental_change_' || s, 'rental_changes', c.id::text, jsonb_build_object('hash', c.terms_hash), left(p_ip, 64));
  return s;
end $$;

/** Equipe confirma a entrega: posse, veículo, prazo e cobrança mudam juntos ou nada muda. Repetir não duplica. */
create or replace function public.apply_rental_change(p_id uuid, p_km_in integer default null, p_km_out integer default null, p_at timestamptz default null) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('swaps', 'operate'); c public.rental_changes; r public.rentals; cur public.vehicle_possession; t timestamptz := coalesce(p_at, now()); v_bill jsonb;
begin
  select * into c from public.rental_changes where id = p_id and organization_id = v for update;
  if not found then raise exception 'Mudança não encontrada.' using errcode = 'P0002'; end if;
  if c.status = 'applied' then return 'applied'; end if;
  if c.status <> 'accepted' then raise exception 'O locatário ainda não aceitou esta mudança.' using errcode = 'P0001'; end if;
  select * into r from public.rentals where id = c.rental_id for update;
  if r.vehicle_id <> c.from_vehicle or r.status not in ('active', 'late') then raise exception 'A locação mudou depois da proposta. Refaça a proposta.' using errcode = 'P0001'; end if;
  if c.kind = 'swap' then
    if p_km_in is null or p_km_out is null then raise exception 'Informe a quilometragem dos dois veículos na troca.' using errcode = 'P0001'; end if;
    update public.vehicle_holds set status = 'converted' where id = c.hold_id;
    perform public.ensure_rental_possession(v, r.id);
    select * into cur from public.vehicle_possession where rental_id = r.id and superseded_at is null and from_at < t and coalesce(to_at, 'infinity') > t for update;
    if not found then raise exception 'O horário da troca está fora do período da locação.' using errcode = 'P0001'; end if;
    update public.vehicle_possession set to_at = t where id = cur.id;
    insert into public.vehicle_possession (organization_id, vehicle_id, rental_id, driver_client_id, payer_client_id, from_at, to_at, source, note, created_by)
    values (v, c.to_vehicle, r.id, cur.driver_client_id, cur.payer_client_id, t, cur.to_at, 'swap', c.reason, (select auth.uid()));
    update public.rentals set vehicle_id = c.to_vehicle where id = r.id;
    update public.vehicles set status = 'available', odometer = greatest(coalesce(odometer, 0), p_km_in) where id = c.from_vehicle and status = 'rented';
    update public.vehicles set status = 'rented', odometer = greatest(coalesce(odometer, 0), p_km_out) where id = c.to_vehicle;
  else
    v_bill := case when r.billing ? 'until' then r.billing || jsonb_build_object('until', c.new_end_date) else r.billing end;
    update public.vehicle_possession set to_at = null where rental_id = r.id and superseded_at is null and to_at = public.local_at(r.end_date, r.end_time, public.unit_tz(v, r.unit_id), true);
    update public.rentals set end_date = c.new_end_date, end_time = coalesce(c.new_end_time, end_time), billing = v_bill, status = 'active' where id = r.id;
  end if;
  if c.charge_cents > 0 then
    update public.rentals set receipts = receipts || jsonb_build_array(jsonb_build_object('id', 'chg-' || c.id, 'dueDate', public.sp_today(), 'amount', c.charge_cents / 100.0, 'paid', false, 'description', case c.kind when 'swap' then 'Diferença da troca de veículo' else 'Extensão da locação' end))
     where id = r.id and not exists (select 1 from jsonb_array_elements(receipts) x where x->>'id' = 'chg-' || c.id);
  end if;
  update public.rental_changes set status = 'applied', applied_at = now(), km_in = p_km_in, km_out = p_km_out where id = p_id;
  perform public.log_action(v, 'rental_change_applied', 'rental_changes', p_id::text, jsonb_build_object('rental', r.id, 'kind', c.kind));
  return 'applied';
end $$;

create or replace function public.cancel_rental_change(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('swaps', 'operate'); h uuid;
begin
  update public.rental_changes set status = 'cancelled' where id = p_id and organization_id = v and status in ('proposed', 'accepted') returning hold_id into h;
  if not found then raise exception 'Esta mudança não pode mais ser cancelada.' using errcode = 'P0001'; end if;
  update public.vehicle_holds set status = 'released' where id = h and status = 'active';
  perform public.log_action(v, 'rental_change_cancelled', 'rental_changes', p_id::text);
end $$;

-- ============================================================================
-- 12. Caução: extrato, retenção com contestação e devolução
-- ============================================================================
create table if not exists public.deposit_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text not null references public.rentals(id) on delete cascade,
  -- received/refund/adjust movem dinheiro; preauth é garantia no cartão (não é dinheiro); withhold é proposta de retenção.
  kind text not null check (kind in ('received', 'refund', 'adjust', 'preauth', 'preauth_release', 'withhold')),
  cents integer not null check (cents <> 0 and (kind = 'adjust' or cents > 0)),
  status text not null default 'done' check (status in ('done', 'proposed', 'contested', 'approved', 'rejected')),
  method text, ref text, reason text, evidence_path text,
  contest_text text, contested_at timestamptz, resolution text, resolved_by uuid, resolved_at timestamptz,
  occurred_on date not null, created_by uuid, created_at timestamptz not null default now(),
  check ((kind = 'withhold') = (status <> 'done'))
);
create unique index if not exists deposit_entries_ref_idx on public.deposit_entries (organization_id, kind, ref) where ref is not null;
create index if not exists deposit_entries_rental_idx on public.deposit_entries (rental_id, created_at);
select public.secure_module_table('deposit_entries', 'deposits');

create or replace function public.deposit_totals(p_org uuid, p_rental text) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('received', a.received, 'refunded', a.refunded, 'withheld', a.withheld, 'adjusted', a.adjusted, 'pending', a.pending, 'preauth', a.preauth,
    'balance', a.received + a.adjusted - a.refunded - a.withheld, 'refundable', a.received + a.adjusted - a.refunded - a.withheld - a.pending,
    'planned', (select round(coalesce(deposit, 0) * 100)::int from public.rentals where id = p_rental and organization_id = p_org))
  from (select coalesce(sum(cents) filter (where kind = 'received'), 0)::int received, coalesce(sum(cents) filter (where kind = 'refund'), 0)::int refunded, coalesce(sum(cents) filter (where kind = 'withhold' and status = 'approved'), 0)::int withheld,
               coalesce(sum(cents) filter (where kind = 'adjust'), 0)::int adjusted, coalesce(sum(cents) filter (where kind = 'withhold' and status in ('proposed', 'contested')), 0)::int pending,
               (coalesce(sum(cents) filter (where kind = 'preauth'), 0) - coalesce(sum(cents) filter (where kind = 'preauth_release'), 0))::int preauth
          from public.deposit_entries where organization_id = p_org and rental_id = p_rental) a;
$$;

/** Lança movimento. `ref` torna a operação repetível: o mesmo comprovante ou aviso não conta duas vezes. */
create or replace function public.deposit_move(p_rental text, p_kind text, p_cents integer, p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('deposits', case when p_kind = 'withhold' then 'operate' else 'finance' end); t jsonb; v_ref text := nullif(trim(p->>'ref'), '');
begin
  perform 1 from public.rentals where id = p_rental and organization_id = v for update;
  if not found then raise exception 'Locação não encontrada.' using errcode = 'P0002'; end if;
  if v_ref is not null and exists (select 1 from public.deposit_entries where organization_id = v and kind = p_kind and ref = v_ref) then return public.deposit_totals(v, p_rental); end if;
  t := public.deposit_totals(v, p_rental);
  if p_kind = 'refund' and p_cents > (t->>'refundable')::int then raise exception 'O máximo a devolver agora é R$ %.', to_char((t->>'refundable')::int / 100.0, 'FM999G990D00') using errcode = 'P0001'; end if;
  if p_kind = 'withhold' then
    if p_cents > (t->>'refundable')::int then raise exception 'A retenção é maior que o saldo da caução.' using errcode = 'P0001'; end if;
    if length(trim(coalesce(p->>'reason', ''))) < 5 then raise exception 'Informe o motivo da retenção.' using errcode = 'P0001'; end if;
  end if;
  if p_kind = 'adjust' and (length(trim(coalesce(p->>'reason', ''))) < 5 or (t->>'balance')::int + p_cents < (t->>'pending')::int) then raise exception 'Ajuste sem motivo ou maior que o saldo.' using errcode = 'P0001'; end if;
  if p_kind = 'preauth_release' and p_cents > (t->>'preauth')::int then raise exception 'Valor maior que a garantia em aberto.' using errcode = 'P0001'; end if;
  insert into public.deposit_entries (organization_id, rental_id, kind, cents, status, method, ref, reason, evidence_path, occurred_on, created_by)
  values (v, p_rental, p_kind, p_cents, case when p_kind = 'withhold' then 'proposed' else 'done' end, nullif(p->>'method', ''), v_ref, nullif(trim(p->>'reason'), ''), nullif(p->>'evidencePath', ''), coalesce(nullif(p->>'date', '')::date, public.sp_today()), (select auth.uid()));
  perform public.log_action(v, 'deposit_' || p_kind, 'rentals', p_rental, jsonb_build_object('cents', p_cents, 'ref', v_ref));
  return public.deposit_totals(v, p_rental);
end $$;

/** Decide a retenção. Contestada não pode ser apropriada: primeiro a contestação é respondida por escrito. */
create or replace function public.deposit_decide(p_id uuid, p_action text, p_text text) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('deposits', 'finance'); e public.deposit_entries; s text;
begin
  select * into e from public.deposit_entries where id = p_id and organization_id = v and kind = 'withhold' for update;
  if not found then raise exception 'Retenção não encontrada.' using errcode = 'P0002'; end if;
  if length(trim(coalesce(p_text, ''))) < 5 then raise exception 'Escreva a justificativa.' using errcode = 'P0001'; end if;
  if p_action = 'approve' then
    if e.status = 'approved' then return 'approved'; end if;
    if e.status = 'contested' then raise exception 'O locatário contestou: responda a contestação antes de reter.' using errcode = 'P0001'; end if;
    if e.status <> 'proposed' then raise exception 'Esta retenção já foi decidida.' using errcode = 'P0001'; end if;
    s := 'approved';
  elsif p_action = 'reject' and e.status in ('proposed', 'contested') then s := 'rejected';
  elsif p_action = 'answer_contest' and e.status = 'contested' then s := 'proposed';
  else raise exception 'Ação não permitida nesta etapa.' using errcode = 'P0001';
  end if;
  update public.deposit_entries set status = s, resolution = concat_ws(E'\n', resolution, to_char(now(), 'YYYY-MM-DD') || ': ' || trim(p_text)), resolved_by = (select auth.uid()), resolved_at = now() where id = p_id;
  perform public.log_action(v, 'deposit_' || p_action, 'deposit_entries', p_id::text, jsonb_build_object('cents', e.cents));
  return s;
end $$;

create or replace function public.contest_withhold_internal(p_org uuid, p_id uuid, p_text text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if length(trim(coalesce(p_text, ''))) < 5 then raise exception 'Explique o motivo da contestação.' using errcode = 'P0001'; end if;
  update public.deposit_entries set status = 'contested', contest_text = trim(p_text), contested_at = now() where id = p_id and organization_id = p_org and kind = 'withhold' and status in ('proposed', 'contested');
  if not found then raise exception 'Esta retenção não está aberta para contestação.' using errcode = 'P0001'; end if;
end $$;
/** Contestação registrada pela equipe (telefone, balcão) ou feita pelo próprio locatário no app. */
create or replace function public.deposit_contest(p_id uuid, p_text text) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid; v_client text := public.current_client_id();
begin
  select e.organization_id into v from public.deposit_entries e join public.rentals r on r.id = e.rental_id where e.id = p_id and r.client_id = v_client;
  if v is null then v := public.require_module('deposits', 'operate'); elsif not public.org_module_on(v, 'deposits') then raise exception 'Recurso indisponível.' using errcode = '42501'; end if;
  perform public.contest_withhold_internal(v, p_id, p_text);
  insert into public.audit_log (organization_id, actor_type, actor_id, action, entity, entity_id) values (v, case when v_client is null then 'staff' else 'client' end, (select auth.uid())::text, 'deposit_contest', 'deposit_entries', p_id::text);
end $$;

/** Extrato para a equipe ou para o próprio locatário (sem observações internas). */
create or replace function public.deposit_statement(p_rental text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v uuid; v_client text := public.current_client_id(); mine boolean := false;
begin
  select organization_id into v from public.rentals where id = p_rental and client_id = v_client;
  if v is not null then mine := true; if not public.org_module_on(v, 'deposits') then return null; end if;
  else v := public.require_module('deposits', 'read'); perform public.assert_org(v, 'rentals', p_rental, 'Locação'); end if;
  return jsonb_build_object('totals', public.deposit_totals(v, p_rental), 'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'cents', e.cents, 'status', e.status, 'date', e.occurred_on, 'reason', e.reason, 'method', e.method, 'contest', e.contest_text, 'resolution', e.resolution,
    'ref', case when mine then null else e.ref end) order by e.occurred_on, e.created_at) from public.deposit_entries e where e.organization_id = v and e.rental_id = p_rental), '[]'));
end $$;

-- ============================================================================
-- Permissões
-- ============================================================================
revoke all on function public.quote_price(uuid, uuid, uuid, timestamptz, timestamptz, uuid[]), public.create_quote(uuid, jsonb, text, uuid), public.pick_group_vehicle(uuid, uuid, uuid, timestamptz, timestamptz, integer), public.quote_for_token(text),
  public.accept_quote(text, integer, text, text, text), public.finalize_quote(uuid, uuid), public.public_quote_options(text), public.assert_unit_open(uuid, uuid, timestamptz, text), public.rental_change_for_token(text), public.answer_rental_change(text, boolean, text, text),
  public.deposit_totals(uuid, text), public.contest_withhold_internal(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.quote_price(uuid, uuid, uuid, timestamptz, timestamptz, uuid[]), public.create_quote(uuid, jsonb, text, uuid), public.quote_for_token(text), public.accept_quote(text, integer, text, text, text), public.finalize_quote(uuid, uuid),
  public.public_quote_options(text), public.rental_change_for_token(text), public.answer_rental_change(text, boolean, text, text), public.deposit_totals(uuid, text) to service_role;
revoke all on function public.apply_import(text, text, text, jsonb), public.revert_import(uuid), public.price_quote(uuid, integer, integer, integer), public.quote_action(uuid, text, jsonb), public.staff_create_quote(jsonb), public.save_vehicle_group(uuid, jsonb), public.save_rate(text, uuid, jsonb),
  public.schedule_risks(integer), public.propose_rental_change(text, jsonb), public.apply_rental_change(uuid, integer, integer, timestamptz), public.cancel_rental_change(uuid), public.deposit_move(text, text, integer, jsonb), public.deposit_decide(uuid, text, text), public.deposit_contest(uuid, text), public.deposit_statement(text) from public, anon;
grant execute on function public.apply_import(text, text, text, jsonb), public.revert_import(uuid), public.price_quote(uuid, integer, integer, integer), public.quote_action(uuid, text, jsonb), public.staff_create_quote(jsonb), public.save_vehicle_group(uuid, jsonb), public.save_rate(text, uuid, jsonb),
  public.schedule_risks(integer), public.propose_rental_change(text, jsonb), public.apply_rental_change(uuid, integer, integer, timestamptz), public.cancel_rental_change(uuid), public.deposit_move(text, text, integer, jsonb), public.deposit_decide(uuid, text, text), public.deposit_contest(uuid, text), public.deposit_statement(text) to authenticated;
