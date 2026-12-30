-- Itens 19 (caso e dossiê), 23 (contestações, notificações e acordos) e 24 (privacidade e preservação).
-- Aditiva; depende de módulo ligado. Reversão: desligar os módulos. Preservações continuam valendo mesmo com o módulo desligado.

-- ============================================================================
-- 19. Caso, vínculos, acesso individual e registro de acesso
-- ============================================================================
create table if not exists public.legal_cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  number integer not null, title text not null check (length(title) between 4 and 160),
  kind text not null default 'other' check (kind in ('collection', 'damage', 'traffic', 'contract', 'other')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'waiting', 'closed')),
  client_id text references public.clients(id) on delete set null, rental_id text references public.rentals(id) on delete set null,
  responsible uuid, summary text, created_by uuid, created_at timestamptz not null default now(), closed_at timestamptz,
  unique (organization_id, number)
);
create table if not exists public.case_links (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.legal_cases(id) on delete cascade,
  entity_type text not null check (entity_type in ('rental', 'contract', 'fine', 'inspection', 'finding', 'dispute', 'incident', 'external_signature')),
  entity_id text not null, label text, created_by uuid, created_at timestamptz not null default now(), unique (case_id, entity_type, entity_id)
);
create table if not exists public.case_files (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.legal_cases(id) on delete cascade,
  name text not null, bucket text not null check (bucket in ('documentos', 'comprovantes', 'vistorias')), path text not null, sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'), size bigint not null check (size > 0), mime text,
  shareable boolean not null default true, created_by uuid, created_at timestamptz not null default now(), unique (case_id, bucket, path)
);
create table if not exists public.case_notes (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.legal_cases(id) on delete cascade, body text not null check (length(body) between 2 and 8000),
  -- Nota restrita: só responsável, dono/administrador e quem recebeu o escopo "notes". Nunca entra no pacote.
  restricted boolean not null default true, author uuid, author_name text, created_at timestamptz not null default now()
);
create table if not exists public.case_tasks (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.legal_cases(id) on delete cascade, title text not null check (length(title) between 3 and 200), due_on date, done_at timestamptz, created_by uuid, created_at timestamptz not null default now()
);
/** Advogado externo: entra com o próprio e-mail, vê só este caso, até a data combinada. Não é membro da locadora. */
create table if not exists public.case_access (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.legal_cases(id) on delete cascade, email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'), user_id uuid,
  scopes text[] not null default '{read}' check (scopes <@ array['read', 'files', 'export', 'notes'] and 'read' = any (scopes)),
  expires_at timestamptz not null, revoked_at timestamptz, invite_hash text, created_by uuid, created_at timestamptz not null default now()
);
create unique index if not exists case_access_one_idx on public.case_access (case_id, lower(email)) where revoked_at is null;
create table if not exists public.case_exports (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.legal_cases(id) on delete cascade, kind text not null check (kind in ('reading', 'originals')), manifest jsonb not null, sha256 text not null, expires_at timestamptz not null, created_by uuid, created_at timestamptz not null default now()
);
create table if not exists public.case_access_log (
  id bigint generated always as identity primary key, organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.legal_cases(id) on delete cascade, actor uuid, external boolean not null default false, action text not null, ref text, created_at timestamptz not null default now()
);

/** Quem pode o quê neste caso. Equipe: responsável, dono/administrador ou gerente. Externo: vínculo vigente e escopo. */
create or replace function public.case_can(p_case uuid, p_scope text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare c public.legal_cases; me uuid := (select auth.uid());
begin
  if me is null then return false; end if;
  select * into c from public.legal_cases where id = p_case;
  if not found or not public.org_module_on(c.organization_id, 'legal_cases') then return false; end if;
  if c.organization_id = public.current_org_id() then
    if public.role_can('settings') or c.responsible = me then return true; end if;
    if p_scope <> 'notes' and public.role_can('operate') and public.role_can('finance') then return true; end if;
  end if;
  return exists (select 1 from public.case_access a where a.case_id = p_case and a.user_id = me and a.revoked_at is null and a.expires_at > now() and p_scope = any (a.scopes));
end $$;
do $$ declare t text; begin
  foreach t in array array['legal_cases', 'case_links', 'case_files', 'case_notes', 'case_tasks', 'case_access', 'case_exports', 'case_access_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists case_read on public.%I', t);
  end loop;
end $$;
create policy case_read on public.legal_cases for select to authenticated using (public.case_can(id, 'read'));
create policy case_read on public.case_links for select to authenticated using (public.case_can(case_id, 'read'));
create policy case_read on public.case_tasks for select to authenticated using (public.case_can(case_id, 'read'));
create policy case_read on public.case_files for select to authenticated using (public.case_can(case_id, 'files'));
create policy case_read on public.case_notes for select to authenticated using (public.case_can(case_id, case when restricted then 'notes' else 'read' end));
create policy case_read on public.case_access for select to authenticated using (organization_id = public.current_org_id() and public.case_can(case_id, 'read'));
create policy case_read on public.case_exports for select to authenticated using (public.case_can(case_id, 'export'));
create policy case_read on public.case_access_log for select to authenticated using (organization_id = public.current_org_id() and public.role_can('settings'));

create or replace function public.log_case(p_case uuid, p_action text, p_ref text default null) returns void language sql security definer set search_path = '' as $$
  insert into public.case_access_log (organization_id, case_id, actor, external, action, ref)
  select c.organization_id, c.id, (select auth.uid()), c.organization_id is distinct from public.current_org_id(), p_action, p_ref from public.legal_cases c where c.id = p_case;
$$;

create or replace function public.open_case(p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('legal_cases', 'operate'); v_id uuid; l jsonb;
begin
  if nullif(p->>'clientId', '') is not null then perform public.assert_org(v, 'clients', p->>'clientId', 'Cliente'); end if;
  if nullif(p->>'rentalId', '') is not null then perform public.assert_org(v, 'rentals', p->>'rentalId', 'Locação'); end if;
  perform pg_advisory_xact_lock(hashtextextended('case-number:' || v::text, 0));
  insert into public.legal_cases (organization_id, number, title, kind, client_id, rental_id, responsible, summary, created_by)
  values (v, coalesce((select max(number) from public.legal_cases where organization_id = v), 0) + 1, trim(p->>'title'), coalesce(nullif(p->>'kind', ''), 'other'), nullif(p->>'clientId', ''), nullif(p->>'rentalId', ''), coalesce(nullif(p->>'responsible', '')::uuid, (select auth.uid())), p->>'summary', (select auth.uid())) returning id into v_id;
  if nullif(p->>'rentalId', '') is not null then insert into public.case_links (organization_id, case_id, entity_type, entity_id, created_by) values (v, v_id, 'rental', p->>'rentalId', (select auth.uid())); end if;
  for l in select value from jsonb_array_elements(coalesce(p->'links', '[]')) loop perform public.case_action(v_id, 'link', l); end loop;
  perform public.log_action(v, 'case_opened', 'legal_cases', v_id::text);
  return v_id;
end $$;

create or replace function public.case_action(p_case uuid, p_action text, p jsonb default '{}'::jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('legal_cases', 'operate'); v_id uuid; v_table text;
begin
  if not exists (select 1 from public.legal_cases where id = p_case and organization_id = v) or not public.case_can(p_case, 'read') then raise exception 'Caso não encontrado.' using errcode = 'P0002'; end if;
  if p_action = 'link' then
    v_table := case p->>'type' when 'rental' then 'rentals' when 'contract' then 'contracts' when 'fine' then 'fines' when 'inspection' then 'tenant_inspections' when 'finding' then 'inspection_findings' when 'dispute' then 'disputes' when 'incident' then 'vehicle_incidents' when 'external_signature' then 'external_signatures' end;
    if v_table is null then raise exception 'Tipo de documento inválido.' using errcode = 'P0001'; end if;
    perform public.assert_org(v, v_table, p->>'id', 'Registro');
    insert into public.case_links (organization_id, case_id, entity_type, entity_id, label, created_by) values (v, p_case, p->>'type', p->>'id', p->>'label', (select auth.uid())) on conflict (case_id, entity_type, entity_id) do update set label = coalesce(excluded.label, public.case_links.label) returning id into v_id;
  elsif p_action = 'unlink' then delete from public.case_links where id = (p->>'id')::uuid and case_id = p_case returning id into v_id;
  elsif p_action = 'file' then
    if split_part(p->>'path', '/', 1) <> v::text or p->>'path' like '%..%' then raise exception 'Arquivo fora da pasta da locadora.' using errcode = '42501'; end if;
    insert into public.case_files (organization_id, case_id, name, bucket, path, sha256, size, mime, shareable, created_by) values (v, p_case, left(p->>'name', 200), p->>'bucket', p->>'path', p->>'sha256', (p->>'size')::bigint, p->>'mime', coalesce((p->>'shareable')::boolean, true), (select auth.uid())) returning id into v_id;
  elsif p_action = 'note' then
    insert into public.case_notes (organization_id, case_id, body, restricted, author) values (v, p_case, trim(p->>'body'), coalesce((p->>'restricted')::boolean, true), (select auth.uid())) returning id into v_id;
  elsif p_action = 'task' then
    insert into public.case_tasks (organization_id, case_id, title, due_on, created_by) values (v, p_case, trim(p->>'title'), nullif(p->>'dueOn', '')::date, (select auth.uid())) returning id into v_id;
  elsif p_action = 'task_done' then update public.case_tasks set done_at = now() where id = (p->>'id')::uuid and case_id = p_case returning id into v_id;
  elsif p_action = 'status' then
    update public.legal_cases set status = p->>'status', closed_at = case when p->>'status' = 'closed' then now() end where id = p_case returning id into v_id;
  elsif p_action = 'grant' then
    if not public.role_can('settings') then raise exception 'Só o dono ou administrador libera acesso externo.' using errcode = '42501'; end if;
    if (p->>'expiresAt')::timestamptz <= now() or (p->>'expiresAt')::timestamptz > now() + interval '1 year' then raise exception 'Escolha um prazo de até um ano.' using errcode = 'P0001'; end if;
    update public.case_access set revoked_at = now() where case_id = p_case and lower(email) = lower(p->>'email') and revoked_at is null;
    insert into public.case_access (organization_id, case_id, email, scopes, expires_at, created_by) values (v, p_case, lower(trim(p->>'email')), array(select distinct x from jsonb_array_elements_text(coalesce(p->'scopes', '[]') || '["read"]') x), (p->>'expiresAt')::timestamptz, (select auth.uid())) returning id into v_id;
  elsif p_action = 'revoke' then
    if not public.role_can('settings') then raise exception 'Só o dono ou administrador encerra acesso externo.' using errcode = '42501'; end if;
    update public.case_access set revoked_at = now() where id = (p->>'id')::uuid and case_id = p_case and revoked_at is null returning id into v_id;
  else raise exception 'Ação inválida.' using errcode = 'P0001';
  end if;
  if v_id is null then raise exception 'Registro não encontrado.' using errcode = 'P0002'; end if;
  perform public.log_case(p_case, p_action, v_id::text);
  return v_id;
end $$;

/** Casos de quem acessa: liga o convite ao usuário pelo e-mail CONFIRMADO e devolve só os vigentes. */
create or replace function public.my_cases(p_search text default null) returns table (id uuid, number integer, title text, status text, kind text, scopes text[], expires_at timestamptz, organization text)
language plpgsql security definer set search_path = '' as $$
declare u auth.users;
begin
  select * into u from auth.users x where x.id = (select auth.uid());
  if u.id is null or u.email_confirmed_at is null then return; end if;
  return query select c.id, c.number, c.title, c.status, c.kind, a.scopes, a.expires_at, o.name from public.case_access a join public.legal_cases c on c.id = a.case_id join public.organizations o on o.id = c.organization_id
    where a.user_id = u.id and a.revoked_at is null and a.expires_at > now() and public.org_module_on(c.organization_id, 'legal_cases') and (p_search is null or c.title ilike '%' || p_search || '%') order by c.created_at desc;
end $$;

/** Linha do tempo com a origem de cada fato. Vínculo que sumiu aparece como lacuna. Sem CPF, telefone ou endereço. */
create or replace function public.case_timeline(p_case uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare ev jsonb := '[]'; gaps jsonb := '[]'; l record; r public.rentals; k public.contracts; f public.fines; x record;
begin
  if not public.case_can(p_case, 'read') then raise exception 'Caso não encontrado.' using errcode = 'P0002'; end if;
  for l in select * from public.case_links where case_id = p_case loop
    if l.entity_type = 'rental' then
      select * into r from public.rentals where id = l.entity_id and organization_id = l.organization_id;
      if not found then gaps := gaps || jsonb_build_object('type', l.entity_type, 'id', l.entity_id, 'message', 'Locação não encontrada no sistema.'); continue; end if;
      ev := ev || jsonb_build_object('at', r.start_date, 'type', 'rental', 'id', r.id, 'title', 'Início da locação', 'detail', (select name || ' · ' || plate from public.vehicles where id = r.vehicle_id));
      if r.end_date is not null then ev := ev || jsonb_build_object('at', r.end_date, 'type', 'rental', 'id', r.id, 'title', case when r.status = 'finished' then 'Fim da locação' else 'Devolução prevista' end); end if;
      ev := ev || coalesce((select jsonb_agg(jsonb_build_object('at', e->>'dueDate', 'type', 'receipt', 'id', e->>'id', 'title', 'Vencimento de parcela', 'cents', round((e->>'amount')::numeric * 100), 'detail', case when (e->>'paid')::boolean then 'Paga em ' || coalesce(e->>'paidAt', 'data não informada') when (e->>'cancelled')::boolean then 'Cancelada' else 'Em aberto' end)) from jsonb_array_elements(r.receipts) e), '[]');
      ev := ev || coalesce((select jsonb_agg(jsonb_build_object('at', p.from_at, 'type', 'possession', 'id', p.id, 'title', case p.source when 'swap' then 'Troca de veículo' when 'driver_change' then 'Troca de condutor' else 'Entrega do veículo' end, 'detail', v.plate)) from public.vehicle_possession p join public.vehicles v on v.id = p.vehicle_id where p.rental_id = r.id and p.superseded_at is null), '[]');
      if not exists (select 1 from public.contracts where rental_id = r.id) then gaps := gaps || jsonb_build_object('type', 'contract', 'id', r.id, 'message', 'Nenhum contrato vinculado à locação.'); end if;
      if r.delivery_inspection is null and not exists (select 1 from public.tenant_inspections where rental_id = r.id and kind = 'delivery') then gaps := gaps || jsonb_build_object('type', 'inspection', 'id', r.id, 'message', 'Não há vistoria de entrega.'); end if;
    elsif l.entity_type = 'contract' then
      select * into k from public.contracts where id = l.entity_id and organization_id = l.organization_id;
      if not found then gaps := gaps || jsonb_build_object('type', l.entity_type, 'id', l.entity_id, 'message', 'Contrato não encontrado no sistema.'); continue; end if;
      ev := ev || jsonb_build_object('at', k.issued_at, 'type', 'contract', 'id', k.id, 'title', 'Contrato emitido', 'hash', k.content_hash);
      if k.signed_at is not null then ev := ev || jsonb_build_object('at', k.signed_at, 'type', 'contract', 'id', k.id, 'title', 'Contrato assinado', 'detail', k.signed_name, 'hash', k.content_hash);
      else gaps := gaps || jsonb_build_object('type', 'contract', 'id', k.id, 'message', 'Contrato sem assinatura registrada.'); end if;
    elsif l.entity_type = 'fine' then
      select * into f from public.fines where id = l.entity_id and organization_id = l.organization_id;
      if not found then gaps := gaps || jsonb_build_object('type', l.entity_type, 'id', l.entity_id, 'message', 'Multa não encontrada no sistema.'); continue; end if;
      ev := ev || jsonb_build_object('at', f.infraction_date, 'type', 'fine', 'id', f.id, 'title', 'Autuação ' || f.notice_number, 'detail', f.description, 'cents', round(f.amount * 100));
      if f.receipt_path is null then gaps := gaps || jsonb_build_object('type', 'fine', 'id', f.id, 'message', 'Sem arquivo da notificação da multa ' || f.notice_number || '.'); end if;
    elsif l.entity_type = 'finding' then
      for x in select * from public.inspection_findings where id::text = l.entity_id and organization_id = l.organization_id loop
        ev := ev || jsonb_build_object('at', x.created_at, 'type', 'finding', 'id', x.id, 'title', 'Apontamento de vistoria', 'detail', x.description, 'cents', x.estimate_cents, 'status', x.status);
        if x.before_path is null then gaps := gaps || jsonb_build_object('type', 'finding', 'id', x.id, 'message', 'Falta a foto da entrega deste ponto.'); end if;
      end loop;
    elsif l.entity_type = 'dispute' then
      for x in select * from public.disputes where id::text = l.entity_id and organization_id = l.organization_id loop ev := ev || jsonb_build_object('at', x.created_at, 'type', 'dispute', 'id', x.id, 'title', 'Contestação', 'detail', x.reason, 'cents', x.cents, 'status', x.status); end loop;
    elsif l.entity_type in ('inspection', 'incident') then
      if l.entity_type = 'inspection' then for x in select id, created_at, kind, damages from public.tenant_inspections where id = l.entity_id and organization_id = l.organization_id loop ev := ev || jsonb_build_object('at', x.created_at, 'type', 'inspection', 'id', x.id, 'title', 'Vistoria enviada pelo aplicativo', 'detail', x.damages); end loop;
      else for x in select id, created_at, description from public.vehicle_incidents where id = l.entity_id and organization_id = l.organization_id loop ev := ev || jsonb_build_object('at', x.created_at, 'type', 'incident', 'id', x.id, 'title', 'Ocorrência informada', 'detail', x.description); end loop; end if;
    end if;
  end loop;
  ev := ev || coalesce((select jsonb_agg(jsonb_build_object('at', created_at, 'type', 'note', 'id', id, 'title', 'Nota do caso', 'detail', body)) from public.case_notes where case_id = p_case and not restricted), '[]');
  if public.case_can(p_case, 'files') then ev := ev || coalesce((select jsonb_agg(jsonb_build_object('at', created_at, 'type', 'file', 'id', id, 'title', 'Documento anexado', 'detail', name, 'hash', sha256)) from public.case_files where case_id = p_case and shareable), '[]'); end if;
  return jsonb_build_object('events', (select coalesce(jsonb_agg(e order by (e->>'at')::timestamptz), '[]') from jsonb_array_elements(ev) e), 'gaps', gaps);
end $$;

/** Autoriza e registra a geração ou o download do pacote. Devolve só arquivos compartilháveis. */
create or replace function public.case_export_manifest(p_case uuid, p_kind text) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.case_can(p_case, 'export') then raise exception 'Seu acesso não permite exportar este caso.' using errcode = '42501'; end if;
  perform public.log_case(p_case, 'export_' || p_kind);
  return jsonb_build_object('case', (select jsonb_build_object('id', id, 'number', number, 'title', title, 'kind', kind, 'status', status, 'summary', summary) from public.legal_cases where id = p_case), 'timeline', public.case_timeline(p_case),
    'files', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'bucket', bucket, 'path', path, 'sha256', sha256, 'size', size, 'mime', mime, 'addedAt', created_at) order by created_at) from public.case_files where case_id = p_case and shareable), '[]'));
end $$;

-- ============================================================================
-- 23. Contestação, pausa de cobrança, notificação e acordo
-- ============================================================================
create table if not exists public.disputes (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text not null references public.rentals(id) on delete cascade, target_type text not null check (target_type in ('receipt', 'damage', 'fine', 'deposit', 'other')), target_id text,
  cents integer not null default 0 check (cents >= 0), reason text not null check (length(reason) >= 5),
  status text not null default 'open' check (status in ('open', 'accepted', 'rejected', 'withdrawn', 'settled')),
  opened_by text not null check (opened_by in ('client', 'staff')), resolution text, reopened integer not null default 0, resolved_by uuid, resolved_at timestamptz, created_by uuid, created_at timestamptz not null default now()
);
create unique index if not exists disputes_open_idx on public.disputes (organization_id, rental_id, target_type, coalesce(target_id, '')) where status = 'open';
create table if not exists public.agreements (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text not null references public.rentals(id) on delete cascade, version integer not null default 1,
  status text not null default 'draft' check (status in ('draft', 'approved', 'applied', 'cancelled')),
  -- Memória de cálculo: parcelas de origem com o saldo do dia da minuta.
  sources jsonb not null, installments jsonb not null, original_cents integer not null, agreed_cents integer not null check (agreed_cents > 0), terms text not null check (length(terms) >= 30), terms_hash text not null,
  approved_by uuid, approved_at timestamptz, applied_at timestamptz, created_by uuid, created_at timestamptz not null default now()
);
create table if not exists public.legal_notices (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text references public.rentals(id) on delete cascade, case_id uuid references public.legal_cases(id) on delete set null, subject text not null, body text not null check (length(body) >= 30), calculation jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'approved', 'sent', 'cancelled')), approved_by uuid, approved_at timestamptz, sent_at timestamptz, delivery_proof text, created_by uuid, created_at timestamptz not null default now(),
  check (status <> 'sent' or (approved_at is not null and length(trim(coalesce(delivery_proof, ''))) >= 3))
);
select public.secure_module_table(t, 'disputes') from unnest(array['disputes', 'agreements', 'legal_notices']) t;

/** Marca ou desmarca a parcela como contestada: todos os canais de cobrança leem esta marca. */
create or replace function public.sync_dispute_flag(p_rental text, p_receipt text) returns void language plpgsql security definer set search_path = '' as $$
declare v_open boolean := exists (select 1 from public.disputes where rental_id = p_rental and target_type = 'receipt' and target_id = p_receipt and status = 'open');
begin
  update public.rentals set receipts = (select jsonb_agg(case when e->>'id' = p_receipt then case when v_open then e || '{"disputed": true}' else e - 'disputed' end else e end order by o) from jsonb_array_elements(receipts) with ordinality x(e, o)) where id = p_rental;
  if v_open then update public.jobs set status = 'cancelled', payload = '{}', last_error = 'Parcela contestada.', finished_at = now() where status = 'pending' and kind = 'alerts.charge' and payload->>'receiptId' = p_receipt; end if;
  if v_open then update public.auto_pix_charges set status = 'cancelled', reason = 'Parcela contestada.', updated_at = now() where rental_id = p_rental and receipt_id = p_receipt and status = 'scheduled'; end if;
end $$;

create or replace function public.open_dispute(p_rental text, p_type text, p_target text, p_cents integer, p_reason text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid; v_client text := public.current_client_id(); mine boolean := false; v_id uuid;
begin
  select organization_id into v from public.rentals where id = p_rental and client_id = v_client;
  if v is not null and public.org_module_on(v, 'disputes') then mine := true; else v := public.require_module('disputes', 'operate'); perform public.assert_org(v, 'rentals', p_rental, 'Locação'); end if;
  perform 1 from public.rentals where id = p_rental for update;
  if p_type = 'receipt' and not exists (select 1 from public.rentals r, jsonb_array_elements(r.receipts) e where r.id = p_rental and e->>'id' = p_target and not coalesce((e->>'paid')::boolean, false) and not coalesce((e->>'cancelled')::boolean, false)) then raise exception 'Esta parcela não está em aberto.' using errcode = 'P0001'; end if;
  insert into public.disputes (organization_id, rental_id, target_type, target_id, cents, reason, opened_by, created_by) values (v, p_rental, p_type, p_target, coalesce(p_cents, 0), trim(p_reason), case when mine then 'client' else 'staff' end, (select auth.uid()))
  on conflict (organization_id, rental_id, target_type, coalesce(target_id, '')) where status = 'open' do nothing returning id into v_id;
  if v_id is null then return (select id from public.disputes where rental_id = p_rental and target_type = p_type and target_id is not distinct from p_target and status = 'open'); end if;
  if p_type = 'receipt' then perform public.sync_dispute_flag(p_rental, p_target); end if;
  insert into public.audit_log (organization_id, actor_type, actor_id, action, entity, entity_id) values (v, case when mine then 'client' else 'staff' end, (select auth.uid())::text, 'dispute_opened', 'disputes', v_id::text);
  return v_id;
end $$;
create or replace function public.resolve_dispute(p_id uuid, p_action text, p_text text) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('disputes', 'finance'); d public.disputes; s text;
begin
  select * into d from public.disputes where id = p_id and organization_id = v for update;
  if not found then raise exception 'Contestação não encontrada.' using errcode = 'P0002'; end if;
  if length(trim(coalesce(p_text, ''))) < 5 then raise exception 'Escreva a decisão.' using errcode = 'P0001'; end if;
  if p_action = 'reopen' and d.status <> 'open' then s := 'open';
  elsif d.status = 'open' and p_action in ('accepted', 'rejected', 'withdrawn') then s := p_action;
  else raise exception 'Ação não permitida nesta etapa.' using errcode = 'P0001'; end if;
  update public.disputes set status = s, resolution = concat_ws(E'\n', resolution, trim(p_text)), reopened = reopened + (s = 'open')::int, resolved_by = case when s <> 'open' then (select auth.uid()) end, resolved_at = case when s <> 'open' then now() end where id = p_id;
  if d.target_type = 'receipt' then perform public.sync_dispute_flag(d.rental_id, d.target_id); end if;
  perform public.log_action(v, 'dispute_' || p_action, 'disputes', p_id::text);
  return s;
end $$;

create or replace function public.receipt_open_cents(e jsonb) returns integer language sql immutable set search_path = '' as $$
  select case when coalesce((e->>'paid')::boolean, false) or coalesce((e->>'cancelled')::boolean, false) then 0 else greatest(0, round(((e->>'amount')::numeric - coalesce((select sum((c->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(e->'cash') = 'array' then e->'cash' else '[]'::jsonb end) c), 0)) * 100))::int end;
$$;
/** Minuta de acordo: guarda o saldo de cada parcela no dia. Nova versão cancela a anterior. */
create or replace function public.draft_agreement(p_rental text, p_receipts text[], p_installments jsonb, p_terms text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('disputes', 'finance'); r public.rentals; src jsonb; v_total integer; v_new integer; v_id uuid;
begin
  select * into r from public.rentals where id = p_rental and organization_id = v for update;
  if not found then raise exception 'Locação não encontrada.' using errcode = 'P0002'; end if;
  select jsonb_agg(jsonb_build_object('id', e->>'id', 'dueDate', e->>'dueDate', 'openCents', public.receipt_open_cents(e))), sum(public.receipt_open_cents(e)) into src, v_total from jsonb_array_elements(r.receipts) e where e->>'id' = any (p_receipts);
  if coalesce(jsonb_array_length(src), 0) <> cardinality(p_receipts) or coalesce(v_total, 0) = 0 or exists (select 1 from jsonb_array_elements(src) s where (s->>'openCents')::int = 0) then raise exception 'Escolha só parcelas em aberto.' using errcode = 'P0001'; end if;
  select sum((i->>'cents')::int) into v_new from jsonb_array_elements(p_installments) i;
  if coalesce(v_new, 0) <= 0 or exists (select 1 from jsonb_array_elements(p_installments) i where (i->>'cents')::int <= 0 or (i->>'dueDate')::date is null) then raise exception 'Confira as parcelas do acordo.' using errcode = 'P0001'; end if;
  update public.agreements set status = 'cancelled' where rental_id = p_rental and status in ('draft', 'approved');
  insert into public.agreements (organization_id, rental_id, version, sources, installments, original_cents, agreed_cents, terms, terms_hash, created_by)
  values (v, p_rental, coalesce((select max(version) from public.agreements where rental_id = p_rental), 0) + 1, src, p_installments, v_total, v_new, trim(p_terms), encode(sha256(convert_to(trim(p_terms), 'UTF8')), 'hex'), (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'agreement_drafted', 'agreements', v_id::text, jsonb_build_object('original', v_total, 'agreed', v_new));
  return v_id;
end $$;
/** Aprovar é humano; aplicar confere de novo os saldos e troca as parcelas uma única vez. */
create or replace function public.agreement_action(p_id uuid, p_action text) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('disputes', 'finance'); a public.agreements; r public.rentals; s jsonb;
begin
  select * into a from public.agreements where id = p_id and organization_id = v for update;
  if not found then raise exception 'Acordo não encontrado.' using errcode = 'P0002'; end if;
  if p_action = 'approve' and a.status = 'draft' then
    if not public.role_can('operate') then raise exception 'Peça a aprovação do gerente ou proprietário.' using errcode = '42501'; end if;
    update public.agreements set status = 'approved', approved_by = (select auth.uid()), approved_at = now() where id = p_id;
  elsif p_action = 'cancel' and a.status in ('draft', 'approved') then update public.agreements set status = 'cancelled' where id = p_id;
  elsif p_action = 'apply' then
    if a.status = 'applied' then return 'applied'; end if;
    if a.status <> 'approved' then raise exception 'O acordo precisa ser aprovado antes.' using errcode = 'P0001'; end if;
    select * into r from public.rentals where id = a.rental_id for update;
    for s in select value from jsonb_array_elements(a.sources) loop
      if not exists (select 1 from jsonb_array_elements(r.receipts) e where e->>'id' = s->>'id' and public.receipt_open_cents(e) = (s->>'openCents')::int) then raise exception 'Uma parcela mudou depois da minuta (pagamento ou ajuste). Refaça o cálculo.' using errcode = 'P0001'; end if;
    end loop;
    update public.rentals set receipts = (
      select jsonb_agg(case when exists (select 1 from jsonb_array_elements(a.sources) z where z->>'id' = e->>'id') then (e - 'disputed') || jsonb_build_object('cancelled', true, 'cancelledAt', public.sp_today(), 'cancelReason', 'Substituída pelo acordo v' || a.version) else e end order by o) from jsonb_array_elements(receipts) with ordinality x(e, o))
      || (select jsonb_agg(jsonb_build_object('id', 'agr-' || a.id || '-' || n, 'dueDate', i->>'dueDate', 'amount', (i->>'cents')::int / 100.0, 'paid', false, 'description', 'Acordo v' || a.version || ' · parcela ' || n) order by n) from jsonb_array_elements(a.installments) with ordinality y(i, n)) where id = a.rental_id;
    update public.disputes set status = 'settled', resolution = concat_ws(E'\n', resolution, 'Resolvida pelo acordo v' || a.version), resolved_at = now(), resolved_by = (select auth.uid()) where rental_id = a.rental_id and target_type = 'receipt' and status = 'open' and target_id in (select z->>'id' from jsonb_array_elements(a.sources) z);
    update public.agreements set status = 'applied', applied_at = now() where id = p_id;
  else raise exception 'Ação não permitida nesta etapa.' using errcode = 'P0001';
  end if;
  perform public.log_action(v, 'agreement_' || p_action, 'agreements', p_id::text);
  return (select status from public.agreements where id = p_id);
end $$;
create or replace function public.save_notice(p_id uuid, p_action text, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('disputes', 'finance'); n public.legal_notices; v_id uuid := p_id;
begin
  if p_id is null then
    if nullif(p->>'rentalId', '') is not null then perform public.assert_org(v, 'rentals', p->>'rentalId', 'Locação'); end if;
    insert into public.legal_notices (organization_id, rental_id, subject, body, calculation, created_by) values (v, nullif(p->>'rentalId', ''), trim(p->>'subject'), trim(p->>'body'), coalesce(p->'calculation', '[]'), (select auth.uid())) returning id into v_id; return v_id;
  end if;
  select * into n from public.legal_notices where id = p_id and organization_id = v for update;
  if not found then raise exception 'Notificação não encontrada.' using errcode = 'P0002'; end if;
  if p_action = 'edit' and n.status = 'draft' then update public.legal_notices set subject = trim(p->>'subject'), body = trim(p->>'body') where id = p_id;
  elsif p_action = 'approve' and n.status = 'draft' then update public.legal_notices set status = 'approved', approved_by = (select auth.uid()), approved_at = now() where id = p_id;
  elsif p_action = 'sent' and n.status = 'approved' then
    if length(trim(coalesce(p->>'proof', ''))) < 3 then raise exception 'Informe o comprovante de envio (código de rastreio, recibo ou protocolo).' using errcode = 'P0001'; end if;
    update public.legal_notices set status = 'sent', sent_at = now(), delivery_proof = trim(p->>'proof') where id = p_id;
  elsif p_action = 'cancel' and n.status in ('draft', 'approved') then update public.legal_notices set status = 'cancelled' where id = p_id;
  else raise exception 'Ação não permitida nesta etapa.' using errcode = 'P0001'; end if;
  perform public.log_action(v, 'notice_' || p_action, 'legal_notices', p_id::text); return p_id;
end $$;

-- ============================================================================
-- 24. Pedidos do titular, preservação e simulação de descarte
-- ============================================================================
create table if not exists public.privacy_requests (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, protocol text not null,
  client_id text references public.clients(id) on delete set null, kind text not null check (kind in ('access', 'correction', 'deletion', 'portability', 'objection', 'information')), details text,
  status text not null default 'received' check (status in ('received', 'identified', 'in_review', 'answered', 'denied')), channel text not null default 'staff' check (channel in ('app', 'staff')),
  identity_note text, answer text, answered_by uuid, answered_at timestamptz, review_by date, created_by uuid, created_at timestamptz not null default now(), unique (organization_id, protocol)
);
create table if not exists public.legal_holds (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  entity_type text not null check (entity_type in ('client', 'rental', 'contract', 'vehicle')), entity_id text not null, case_id uuid references public.legal_cases(id) on delete set null,
  reason text not null check (length(reason) >= 10), review_on date not null, released_at timestamptz, released_by uuid, release_reason text, created_by uuid, created_at timestamptz not null default now()
);
create unique index if not exists legal_holds_active_idx on public.legal_holds (organization_id, entity_type, entity_id) where released_at is null;
/** Sem linha aprovada, a categoria vai para revisão: o sistema não inventa prazo. */
create table if not exists public.retention_policies (
  organization_id uuid not null references public.organizations(id) on delete cascade, category text not null, months integer check (months between 1 and 600), purpose text, legal_basis text, approved_by uuid, approved_name text, approved_at timestamptz, primary key (organization_id, category)
);
create table if not exists public.disposal_runs (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, result jsonb not null, created_by uuid, created_at timestamptz not null default now());
select public.secure_module_table(t, 'privacy', 'settings') from unnest(array['privacy_requests', 'legal_holds', 'retention_policies', 'disposal_runs']) t;

/** Preservado: o próprio registro, o cliente dele ou a locação dele. Vale mesmo com o módulo desligado. */
create or replace function public.on_hold(p_org uuid, p_type text, p_id text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.legal_holds h where h.organization_id = p_org and h.released_at is null and (
    (h.entity_type = p_type and h.entity_id = p_id)
    or (p_type = 'client' and h.entity_type = 'rental' and exists (select 1 from public.rentals r where r.id = h.entity_id and r.client_id = p_id))
    or (p_type = 'client' and h.entity_type = 'contract' and exists (select 1 from public.contracts c join public.rentals r on r.id = c.rental_id where c.id = h.entity_id and r.client_id = p_id))
    or (p_type = 'rental' and h.entity_type = 'client' and exists (select 1 from public.rentals r where r.id = p_id and r.client_id = h.entity_id))
    or (p_type = 'rental' and h.entity_type = 'contract' and exists (select 1 from public.contracts c where c.id = h.entity_id and c.rental_id = p_id))
    or (p_type = 'contract' and h.entity_type = 'rental' and exists (select 1 from public.contracts c where c.id = p_id and c.rental_id = h.entity_id))
    or (p_type = 'contract' and h.entity_type = 'client' and exists (select 1 from public.contracts c join public.rentals r on r.id = c.rental_id where c.id = p_id and r.client_id = h.entity_id))));
$$;
create or replace function public.hold_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.on_hold(old.organization_id, tg_argv[0], old.id::text) then raise exception 'Registro preservado por caso ou pedido legal: libere a preservação antes de excluir.' using errcode = 'P0001'; end if;
  return old;
end $$;
drop trigger if exists aa_hold_guard on public.clients; create trigger aa_hold_guard before delete on public.clients for each row execute function public.hold_guard('client');
drop trigger if exists aa_hold_guard on public.rentals; create trigger aa_hold_guard before delete on public.rentals for each row execute function public.hold_guard('rental');
drop trigger if exists aa_hold_guard on public.contracts; create trigger aa_hold_guard before delete on public.contracts for each row execute function public.hold_guard('contract');

/** Limpeza diária passa a respeitar preservações. Prazos antigos iguais. */
create or replace function public.purge_tenant_data() returns jsonb language plpgsql security definer set search_path = '' as $$
declare t int; d int; a int;
begin
  delete from public.antifraud_telemetry x where created_at < now() - interval '180 days' and not public.on_hold(x.organization_id, 'client', x.client_id);
  get diagnostics t = row_count;
  delete from public.tenant_devices x where active = false and updated_at < now() - interval '1 year' and not public.on_hold(x.organization_id, 'client', x.client_id);
  get diagnostics d = row_count;
  delete from public.audit_log where created_at < now() - interval '5 years';
  get diagnostics a = row_count;
  return jsonb_build_object('telemetry', t, 'devices', d, 'audit', a);
end $$;
revoke all on function public.purge_tenant_data() from public, anon, authenticated; grant execute on function public.purge_tenant_data() to service_role;

create or replace function public.set_hold(p_type text, p_id text, p_reason text, p_review date, p_case uuid default null) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('privacy', 'settings'); v_id uuid;
begin
  perform public.assert_org(v, case p_type when 'client' then 'clients' when 'rental' then 'rentals' when 'contract' then 'contracts' else 'vehicles' end, p_id, 'Registro');
  insert into public.legal_holds (organization_id, entity_type, entity_id, case_id, reason, review_on, created_by) values (v, p_type, p_id, p_case, trim(p_reason), p_review, (select auth.uid())) on conflict (organization_id, entity_type, entity_id) where released_at is null do update set review_on = excluded.review_on returning id into v_id;
  perform public.log_action(v, 'hold_set', p_type, p_id, jsonb_build_object('review', p_review)); return v_id;
end $$;
create or replace function public.release_hold(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('privacy', 'settings');
begin
  if length(trim(coalesce(p_reason, ''))) < 10 then raise exception 'Explique por que a preservação pode terminar.' using errcode = 'P0001'; end if;
  update public.legal_holds set released_at = now(), released_by = (select auth.uid()), release_reason = trim(p_reason) where id = p_id and organization_id = v and released_at is null;
  if not found then raise exception 'Preservação não encontrada.' using errcode = 'P0002'; end if;
  perform public.log_action(v, 'hold_released', 'legal_holds', p_id::text);
end $$;
create or replace function public.open_privacy_request(p_kind text, p_details text, p_client text default null) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid; v_client text := public.current_client_id(); v_ch text := 'app'; v_prot text;
begin
  if v_client is not null and p_client is null then select organization_id into v from public.clients where id = v_client; if not public.org_module_on(v, 'privacy') then raise exception 'Fale com a locadora pelo canal de atendimento.' using errcode = '42501'; end if;
  else v := public.require_module('privacy', 'settings'); v_client := p_client; v_ch := 'staff'; if p_client is not null then perform public.assert_org(v, 'clients', p_client, 'Cliente'); end if; end if;
  v_prot := to_char(public.sp_today(), 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  insert into public.privacy_requests (organization_id, protocol, client_id, kind, details, status, channel, created_by) values (v, v_prot, v_client, p_kind, left(p_details, 2000), case when v_ch = 'app' then 'identified' else 'received' end, v_ch, (select auth.uid()));
  return v_prot;
end $$;
create or replace function public.handle_privacy_request(p_id uuid, p_action text, p_text text) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('privacy', 'settings'); q public.privacy_requests; s text;
begin
  select * into q from public.privacy_requests where id = p_id and organization_id = v for update;
  if not found then raise exception 'Pedido não encontrado.' using errcode = 'P0002'; end if;
  if length(trim(coalesce(p_text, ''))) < 5 then raise exception 'Descreva o que foi conferido ou respondido.' using errcode = 'P0001'; end if;
  s := case when p_action = 'identify' and q.status = 'received' then 'identified' when p_action = 'review' and q.status = 'identified' then 'in_review' when p_action in ('answered', 'denied') and q.status = 'in_review' then p_action end;
  if s is null then raise exception 'Confirme a identidade e revise antes de responder.' using errcode = 'P0001'; end if;
  update public.privacy_requests set status = s, identity_note = case when s = 'identified' then trim(p_text) else identity_note end, answer = case when s in ('answered', 'denied') then trim(p_text) else answer end, answered_by = case when s in ('answered', 'denied') then (select auth.uid()) end, answered_at = case when s in ('answered', 'denied') then now() end where id = p_id;
  perform public.log_action(v, 'privacy_' || s, 'privacy_requests', p_id::text); return s;
end $$;
/** Dados do próprio titular. Sem notas internas, casos, score ou dados de terceiros. */
create or replace function public.privacy_package(p_request uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.require_module('privacy', 'settings'); q public.privacy_requests;
begin
  select * into q from public.privacy_requests where id = p_request and organization_id = v;
  if not found or q.client_id is null then raise exception 'Pedido sem titular identificado.' using errcode = 'P0002'; end if;
  if q.status = 'received' then raise exception 'Confirme a identidade antes de reunir os dados.' using errcode = 'P0001'; end if;
  return jsonb_build_object('cadastro', (select to_jsonb(c) - array['notes', 'user_id', 'organization_id', 'code', 'km_daily', 'km_weekly', 'km_monthly', 'km_period'] from public.clients c where c.id = q.client_id),
    'locacoes', coalesce((select jsonb_agg(jsonb_build_object('inicio', r.start_date, 'fim', r.end_date, 'situacao', r.status, 'veiculo', v2.name, 'placa', v2.plate, 'parcelas', (select jsonb_agg(jsonb_build_object('vencimento', e->>'dueDate', 'valor', e->'amount', 'paga', e->'paid', 'pagamento', e->>'paidAt')) from jsonb_array_elements(r.receipts) e)) order by r.start_date) from public.rentals r join public.vehicles v2 on v2.id = r.vehicle_id where r.client_id = q.client_id), '[]'),
    'multas', coalesce((select jsonb_agg(jsonb_build_object('auto', f.notice_number, 'data', f.infraction_date, 'valor', f.amount)) from public.fines f where f.client_id = q.client_id), '[]'),
    'consentimentos', coalesce((select jsonb_agg(jsonb_build_object('versao', t.policy_version, 'finalidades', t.scopes, 'data', t.consented_at)) from public.tenant_consents t where t.client_id = q.client_id), '[]'),
    'aparelhos', coalesce((select jsonb_agg(jsonb_build_object('modelo', t.device_model, 'sistema', t.platform, 'ultimo_acesso', t.last_seen_at)) from public.tenant_devices t where t.client_id = q.client_id), '[]'));
end $$;
create or replace function public.save_retention(p_category text, p_months integer, p_purpose text, p_basis text, p_name text) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('privacy', 'settings');
begin
  if p_months is not null and (length(trim(coalesce(p_basis, ''))) < 5 or length(trim(coalesce(p_name, ''))) < 5) then raise exception 'Informe a base legal e quem aprovou.' using errcode = 'P0001'; end if;
  insert into public.retention_policies (organization_id, category, months, purpose, legal_basis, approved_by, approved_name, approved_at) values (v, p_category, p_months, p_purpose, p_basis, (select auth.uid()), p_name, now())
  on conflict (organization_id, category) do update set months = excluded.months, purpose = excluded.purpose, legal_basis = excluded.legal_basis, approved_by = excluded.approved_by, approved_name = excluded.approved_name, approved_at = now();
  perform public.log_action(v, 'retention_saved', 'retention_policies', p_category, jsonb_build_object('months', p_months));
end $$;
/** Só simula: conta o que passaria do prazo, o que está preservado e o que não tem política. Nada é apagado. */
create or replace function public.simulate_disposal() returns jsonb language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('privacy', 'settings'); c record; m integer; out jsonb := '[]'; tot integer; old integer; held integer;
begin
  for c in select * from (values ('telemetria', 'antifraud_telemetry', 'created_at', 'client_id'), ('aparelhos', 'tenant_devices', 'updated_at', 'client_id'), ('documentos', 'tenant_documents', 'created_at', 'client_id'), ('vistorias', 'tenant_inspections', 'created_at', 'client_id'), ('ocorrencias', 'vehicle_incidents', 'created_at', 'client_id'), ('comprovantes', 'payment_receipts', 'created_at', 'client_id'), ('conversas', 'whatsapp_messages', 'at', null), ('mensagens_enviadas', 'email_log', 'created_at', null), ('cadastros', 'clients', 'updated_at', 'id')) x(cat, tbl, col, cli) loop
    select months into m from public.retention_policies where organization_id = v and category = c.cat and approved_at is not null;
    execute format('select count(*)::int from public.%I where organization_id = $1', c.tbl) into tot using v;
    old := null; held := null;
    if m is not null then
      execute format('select count(*)::int, count(*) filter (where %s)::int from public.%I x where organization_id = $1 and %I < now() - make_interval(months => $2)', case when c.cli is null then 'false' else format('public.on_hold($1, ''client'', x.%I)', c.cli) end, c.tbl, c.col) into old, held using v, m;
    end if;
    out := out || jsonb_build_object('category', c.cat, 'total', tot, 'months', m, 'expired', old, 'held', held, 'disposable', old - held, 'review', m is null);
  end loop;
  insert into public.disposal_runs (organization_id, result, created_by) values (v, out, (select auth.uid()));
  return out;
end $$;

revoke all on function public.log_case(uuid, text, text), public.sync_dispute_flag(text, text), public.on_hold(uuid, text, text), public.hold_guard() from public, anon, authenticated;
revoke all on function public.case_can(uuid, text), public.open_case(jsonb), public.case_action(uuid, text, jsonb), public.my_cases(text), public.case_timeline(uuid), public.case_export_manifest(uuid, text), public.open_dispute(text, text, text, integer, text), public.resolve_dispute(uuid, text, text), public.draft_agreement(text, text[], jsonb, text), public.agreement_action(uuid, text), public.save_notice(uuid, text, jsonb),
  public.set_hold(text, text, text, date, uuid), public.release_hold(uuid, text), public.open_privacy_request(text, text, text), public.handle_privacy_request(uuid, text, text), public.privacy_package(uuid), public.save_retention(text, integer, text, text, text), public.simulate_disposal() from public, anon;
grant execute on function public.case_can(uuid, text), public.open_case(jsonb), public.case_action(uuid, text, jsonb), public.my_cases(text), public.case_timeline(uuid), public.case_export_manifest(uuid, text), public.open_dispute(text, text, text, integer, text), public.resolve_dispute(uuid, text, text), public.draft_agreement(text, text[], jsonb, text), public.agreement_action(uuid, text), public.save_notice(uuid, text, jsonb),
  public.set_hold(text, text, text, date, uuid), public.release_hold(uuid, text), public.open_privacy_request(text, text, text), public.handle_privacy_request(uuid, text, text), public.privacy_package(uuid), public.save_retention(text, integer, text, text, text), public.simulate_disposal() to authenticated;

-- ============================================================================
-- Arquivos: documento de caso só para quem acessa o caso; originais não são trocados nem apagados
-- ============================================================================
create or replace function public.storage_original_kind(p_name text) returns text language sql immutable set search_path = '' as $$
  select case when split_part(p_name, '/', 2) = 'casos' then 'case' when split_part(p_name, '/', 2) = 'vistorias' or split_part(p_name, '/', 4) = 'externa' then 'original' end;
$$;
create or replace function public.can_read_case_path(p_name text) returns boolean language plpgsql stable security definer set search_path = '' as $$
begin return public.case_can(split_part(p_name, '/', 3)::uuid, 'files'); exception when others then return false; end $$;
grant execute on function public.storage_original_kind(text) to authenticated, anon, service_role;
revoke all on function public.can_read_case_path(text) from public, anon; grant execute on function public.can_read_case_path(text) to authenticated;
drop policy if exists modulos_caso_restrito on storage.objects;
create policy modulos_caso_restrito on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'documentos' or public.storage_original_kind(name) is distinct from 'case' or public.can_read_case_path(name));
drop policy if exists modulos_original_nao_altera on storage.objects;
create policy modulos_original_nao_altera on storage.objects as restrictive for update to authenticated using (public.storage_original_kind(name) is null);
drop policy if exists modulos_original_nao_apaga on storage.objects;
create policy modulos_original_nao_apaga on storage.objects as restrictive for delete to authenticated using (public.storage_original_kind(name) is null);
