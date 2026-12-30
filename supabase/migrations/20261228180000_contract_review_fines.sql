-- Itens 20 (cláusulas, revisão e aditivos), 21 (assinatura externa conferida) e 22 (multas, indicação e protocolo).
-- Aditiva; depende de módulo ligado. Documento já emitido ou assinado não é alterado.

-- ============================================================================
-- 20. Biblioteca de cláusulas por versão e aditivos
-- ============================================================================
create table if not exists public.clauses (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  code text not null check (length(code) between 1 and 30), title text not null check (length(title) between 3 and 120), created_at timestamptz not null default now(), unique (organization_id, code)
);
create table if not exists public.clause_versions (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  clause_id uuid not null references public.clauses(id) on delete cascade, version integer not null, body text not null check (length(body) >= 10), hash text not null,
  -- elaboração → revisão → aprovada → vigente → substituída
  status text not null default 'draft' check (status in ('draft', 'review', 'approved', 'active', 'replaced', 'rejected')),
  author uuid, reviewer uuid, review_note text, approved_at timestamptz, active_from timestamptz, created_at timestamptz not null default now(), unique (clause_id, version)
);
create unique index if not exists clause_versions_active_idx on public.clause_versions (clause_id) where status = 'active';
create unique index if not exists clause_versions_open_idx on public.clause_versions (clause_id) where status in ('draft', 'review');
create table if not exists public.contract_amendments (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  contract_id text not null references public.contracts(id) on delete restrict, number integer not null, reason text not null, body text not null check (length(body) >= 30), hash text not null,
  contract_hash text not null, change_id uuid references public.rental_changes(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'cancelled')), approved_by uuid, approved_at timestamptz, created_by uuid, created_at timestamptz not null default now(), unique (contract_id, number)
);
select public.secure_module_table(t, 'clause_review') from unnest(array['clauses', 'clause_versions', 'contract_amendments']) t;

/** Texto aprovado não muda: corrigir abre versão nova. */
create or replace function public.clause_version_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status in ('approved', 'active', 'replaced') and (new.body, new.hash, new.version, new.clause_id) is distinct from (old.body, old.hash, old.version, old.clause_id) then raise exception 'Versão aprovada não pode ser alterada. Crie uma nova.' using errcode = 'P0001'; end if;
  return new;
end $$;
drop trigger if exists clause_version_guard on public.clause_versions;
create trigger clause_version_guard before update on public.clause_versions for each row execute function public.clause_version_guard();

/** Salva rascunho. Se a última versão já foi aprovada, nasce a próxima. */
create or replace function public.save_clause(p_code text, p_title text, p_body text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('clause_review', 'operate'); c uuid; o public.clause_versions; h text := encode(sha256(convert_to(trim(p_body), 'UTF8')), 'hex'); v_id uuid;
begin
  insert into public.clauses (organization_id, code, title) values (v, trim(p_code), trim(p_title)) on conflict (organization_id, code) do update set title = excluded.title returning id into c;
  select * into o from public.clause_versions where clause_id = c and status in ('draft', 'review') for update;
  if found then update public.clause_versions set body = trim(p_body), hash = h, status = 'draft', author = (select auth.uid()), reviewer = null where id = o.id; return o.id; end if;
  if exists (select 1 from public.clause_versions where clause_id = c and status in ('approved', 'active') and hash = h) then return (select id from public.clause_versions where clause_id = c and status in ('approved', 'active') and hash = h order by version desc limit 1); end if;
  insert into public.clause_versions (organization_id, clause_id, version, body, hash, author) values (v, c, coalesce((select max(version) from public.clause_versions where clause_id = c), 0) + 1, trim(p_body), h, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'clause_saved', 'clause_versions', v_id::text); return v_id;
end $$;
/** Aprovação é de quem tem autorização (dono/administrador) e não de quem escreveu, quando há outra pessoa. */
create or replace function public.clause_action(p_id uuid, p_action text, p_note text default null) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('clause_review', case when p_action = 'submit' then 'operate' else 'settings' end); o public.clause_versions; s text;
begin
  select * into o from public.clause_versions where id = p_id and organization_id = v for update;
  if not found then raise exception 'Cláusula não encontrada.' using errcode = 'P0002'; end if;
  if p_action = 'submit' and o.status = 'draft' then s := 'review';
  elsif p_action = 'approve' and o.status = 'review' then
    if length(trim(coalesce(p_note, ''))) < 5 then raise exception 'Registre quem revisou e o parecer.' using errcode = 'P0001'; end if;
    if o.author = (select auth.uid()) and (select count(*) from public.memberships where organization_id = v and role in ('owner', 'admin')) > 1 then raise exception 'Peça a aprovação de outra pessoa autorizada.' using errcode = '42501'; end if;
    s := 'approved';
  elsif p_action = 'reject' and o.status = 'review' then s := 'rejected';
  elsif p_action = 'activate' and o.status = 'approved' then
    update public.clause_versions set status = 'replaced' where clause_id = o.clause_id and status = 'active'; s := 'active';
  else raise exception 'Esta etapa não se aplica à cláusula.' using errcode = 'P0001'; end if;
  update public.clause_versions set status = s, reviewer = case when s in ('approved', 'rejected') then (select auth.uid()) else reviewer end, review_note = coalesce(nullif(trim(p_note), ''), review_note), approved_at = case when s = 'approved' then now() else approved_at end, active_from = case when s = 'active' then now() else active_from end where id = p_id;
  perform public.log_action(v, 'clause_' || p_action, 'clause_versions', p_id::text); return s;
end $$;
create or replace function public.save_amendment(p_contract text, p_reason text, p_body text, p_change uuid default null) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('clause_review', 'operate'); k public.contracts; v_id uuid;
begin
  select * into k from public.contracts where id = p_contract and organization_id = v for update;
  if not found then raise exception 'Contrato não encontrado.' using errcode = 'P0002'; end if;
  if k.status <> 'signed' then raise exception 'O aditivo é para contrato assinado. Contrato pendente: cancele e gere outro.' using errcode = 'P0001'; end if;
  insert into public.contract_amendments (organization_id, contract_id, number, reason, body, hash, contract_hash, change_id, created_by) values (v, p_contract, coalesce((select max(number) from public.contract_amendments where contract_id = p_contract), 0) + 1, trim(p_reason), trim(p_body), encode(sha256(convert_to(trim(p_body), 'UTF8')), 'hex'), k.content_hash, p_change, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'amendment_created', 'contract_amendments', v_id::text, jsonb_build_object('contract', p_contract)); return v_id;
end $$;
create or replace function public.approve_amendment(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('clause_review', 'settings');
begin
  update public.contract_amendments set status = 'approved', approved_by = (select auth.uid()), approved_at = now() where id = p_id and organization_id = v and status = 'draft';
  if not found then raise exception 'Aditivo não encontrado ou já decidido.' using errcode = 'P0002'; end if;
  perform public.log_action(v, 'amendment_approved', 'contract_amendments', p_id::text);
end $$;

-- ============================================================================
-- 21. Assinatura externa: o titular assina no portal oficial; a locadora só confere
-- ============================================================================
create table if not exists public.external_signatures (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  contract_id text not null references public.contracts(id) on delete cascade, document_code text not null unique, version integer not null,
  status text not null default 'waiting' check (status in ('waiting', 'checking', 'partial', 'inconclusive', 'rejected', 'completed', 'cancelled')),
  content_hash text not null, original_path text not null, original_sha256 text not null, signed_path text, signed_sha256 text, uploaded_at timestamptz,
  expected_signers jsonb not null check (jsonb_array_length(expected_signers) > 0), checks jsonb not null default '[]', reviewer uuid, completed_at timestamptz, created_by uuid, created_at timestamptz not null default now(),
  check (status <> 'completed' or (signed_sha256 is not null and signed_sha256 <> original_sha256 and reviewer is not null))
);
create unique index if not exists external_signatures_active_idx on public.external_signatures (contract_id) where status in ('waiting', 'checking', 'partial', 'inconclusive');
select public.secure_module_table('external_signatures', 'external_signature');

create or replace function public.start_external_signature(p_contract text, p_code text, p_path text, p_sha text, p_signers jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('external_signature', 'operate'); k public.contracts; v_id uuid;
begin
  select * into k from public.contracts where id = p_contract and organization_id = v for update;
  if not found then raise exception 'Contrato não encontrado.' using errcode = 'P0002'; end if;
  if k.status <> 'pending' then raise exception 'Este contrato não está aguardando assinatura.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.contract_signature_processes p where p.contract_id = p_contract and p.status in ('sending', 'awaiting_signature', 'partially_signed')) then raise exception 'Há uma assinatura pela Autentique em andamento. Cancele antes.' using errcode = '23P01'; end if;
  insert into public.external_signatures (organization_id, contract_id, document_code, version, content_hash, original_path, original_sha256, expected_signers, created_by)
  values (v, p_contract, p_code, coalesce((select max(version) from public.external_signatures where contract_id = p_contract), 0) + 1, k.content_hash, p_path, p_sha, p_signers, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'external_signature_started', 'external_signatures', v_id::text, jsonb_build_object('contract', p_contract, 'code', p_code)); return v_id;
exception when unique_violation then raise exception 'Já existe uma assinatura externa em andamento para este contrato.' using errcode = '23P01';
end $$;
/** Receber o arquivo não conclui nada: só abre a conferência. */
create or replace function public.upload_external_signature(p_id uuid, p_path text, p_sha text) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('external_signature', 'operate'); e public.external_signatures;
begin
  select * into e from public.external_signatures where id = p_id and organization_id = v for update;
  if not found or e.status not in ('waiting', 'partial', 'inconclusive', 'checking') then raise exception 'Assinatura externa não encontrada ou encerrada.' using errcode = 'P0002'; end if;
  if split_part(p_path, '/', 1) <> v::text then raise exception 'Arquivo fora da pasta da locadora.' using errcode = '42501'; end if;
  if p_sha = e.original_sha256 then raise exception 'Este é o arquivo original, sem assinatura.' using errcode = 'P0001'; end if;
  update public.external_signatures set status = 'checking', signed_path = p_path, signed_sha256 = p_sha, uploaded_at = now() where id = p_id;
  perform public.log_action(v, 'external_signature_uploaded', 'external_signatures', p_id::text, jsonb_build_object('sha256', p_sha)); return 'checking';
end $$;
/** Conferência humana no validador oficial. Só conclui com resultado válido, código certo e todos os signatários. */
create or replace function public.review_external_signature(p_id uuid, p jsonb) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('external_signature', 'settings'); e public.external_signatures; s text; miss jsonb;
begin
  select * into e from public.external_signatures where id = p_id and organization_id = v for update;
  if not found or e.status not in ('checking', 'partial', 'inconclusive') then raise exception 'Envie o PDF assinado antes da conferência.' using errcode = 'P0001'; end if;
  if length(trim(coalesce(p->>'reference', ''))) < 3 then raise exception 'Informe a referência ou o relatório do validador.' using errcode = 'P0001'; end if;
  select coalesce(jsonb_agg(x), '[]') into miss from jsonb_array_elements(e.expected_signers) x where not exists (select 1 from jsonb_array_elements_text(coalesce(p->'signers', '[]')) y where y = x->>'id');
  s := case when upper(trim(coalesce(p->>'code', ''))) <> upper(e.document_code) or not coalesce((p->>'contentMatches')::boolean, false) then 'rejected' when p->>'result' = 'invalid' then 'rejected' when p->>'result' <> 'valid' then 'inconclusive' when jsonb_array_length(miss) > 0 then 'partial' else 'completed' end;
  if s = 'completed' and (select content_hash from public.contracts where id = e.contract_id) <> e.content_hash then s := 'rejected'; end if;
  update public.external_signatures set status = s, reviewer = (select auth.uid()), completed_at = case when s = 'completed' then now() end,
    checks = checks || jsonb_build_object('at', now(), 'by', (select auth.uid()), 'result', p->>'result', 'reference', p->>'reference', 'reportPath', p->>'reportPath', 'code', p->>'code', 'signers', coalesce(p->'signers', '[]'), 'missing', miss, 'status', s, 'sha256', e.signed_sha256, 'note', p->>'note') where id = p_id;
  if s = 'completed' then
    update public.contracts set status = 'signed', signed_name = (select string_agg(x->>'name', ', ') from jsonb_array_elements(e.expected_signers) x), signed_cpf = client_cpf, signed_at = now() where id = e.contract_id and status = 'pending';
  end if;
  perform public.log_action(v, 'external_signature_reviewed', 'external_signatures', p_id::text, jsonb_build_object('status', s, 'reference', p->>'reference')); return s;
end $$;
create or replace function public.cancel_external_signature(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('external_signature', 'operate');
begin
  update public.external_signatures set status = 'cancelled' where id = p_id and organization_id = v and status not in ('completed', 'cancelled');
  if not found then raise exception 'Assinatura externa não encontrada ou encerrada.' using errcode = 'P0002'; end if;
  perform public.log_action(v, 'external_signature_cancelled', 'external_signatures', p_id::text);
end $$;
/** Enquanto a assinatura externa está aberta, o contrato não assina por outro caminho. */
create or replace function public.contract_external_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status and exists (select 1 from public.external_signatures e where e.contract_id = old.id and e.status in ('waiting', 'checking', 'partial', 'inconclusive')) then
    raise exception 'Este contrato está em assinatura externa. Cancele essa assinatura antes de alterar.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists zz_contract_external_guard on public.contracts;
create trigger zz_contract_external_guard before update of status on public.contracts for each row execute function public.contract_external_guard();
create or replace function public.signature_process_external_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.external_signatures e where e.contract_id = new.contract_id and e.status in ('waiting', 'checking', 'partial', 'inconclusive')) then raise exception 'Há uma assinatura externa em andamento para este contrato.' using errcode = '23P01'; end if;
  return new;
end $$;
drop trigger if exists zz_process_external_guard on public.contract_signature_processes;
create trigger zz_process_external_guard before insert on public.contract_signature_processes for each row execute function public.signature_process_external_guard();

-- ============================================================================
-- 22. Multa com hora, candidato com evidência e protocolo real
-- ============================================================================
alter table public.fines add column if not exists infraction_time text check (infraction_time is null or infraction_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'), add column if not exists agency text, add column if not exists place text, add column if not exists unit_id uuid references public.units(id) on delete set null, add column if not exists rental_id text references public.rentals(id) on delete set null;
create table if not exists public.fine_steps (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  fine_id text not null references public.fines(id) on delete cascade, kind text not null check (kind in ('confirm_driver', 'indicate_driver', 'defense', 'appeal', 'payment', 'proof')),
  status text not null default 'open' check (status in ('open', 'ready', 'sent', 'accepted', 'refused', 'dismissed')), due_on date, due_checked_by uuid, due_checked_at timestamptz, draft text,
  protocol text, sent_at timestamptz, proof_path text, note text, updated_by uuid, created_at timestamptz not null default now(), unique (fine_id, kind),
  check (status not in ('sent', 'accepted', 'refused') or (length(trim(coalesce(protocol, ''))) >= 4 and sent_at is not null))
);
select public.secure_module_table('fine_steps', 'fine_protocol');

/** Quem pode ter dirigido, com a evidência. Um único candidato exato = "certain"; hora ausente ou mais de um = conferir. */
create or replace function public.fine_candidates(p_fine text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.require_module('fine_protocol', 'read'); f public.fines; tz text; a timestamptz; b timestamptz; rows jsonb; n integer; all_exact boolean; days boolean;
begin
  select * into f from public.fines where id = p_fine and organization_id = v;
  if not found then raise exception 'Multa não encontrada.' using errcode = 'P0002'; end if;
  tz := public.unit_tz(v, coalesce(f.unit_id, (select unit_id from public.vehicles where id = f.vehicle_id)));
  if f.infraction_time is null then a := f.infraction_date::timestamp at time zone tz; b := (f.infraction_date + 1)::timestamp at time zone tz;
  else a := (f.infraction_date + f.infraction_time::time) at time zone tz; b := a + interval '1 minute'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('rentalId', p.rental_id, 'driverId', p.driver_client_id, 'payerId', p.payer_client_id, 'from', p.from_at, 'to', p.to_at, 'exact', p.exact, 'source', p.source) order by p.from_at), '[]'), count(*), bool_and(p.exact), bool_or(p.driver_client_id is null) into rows, n, all_exact, days from public.possession_at(v, f.vehicle_id, a, b) p;
  return jsonb_build_object('at', case when f.infraction_time is not null then a end, 'timezone', tz, 'candidates', rows,
    'certain', n = 1 and f.infraction_time is not null and coalesce(all_exact, false) and not coalesce(days, true),
    'reason', case when n = 0 then 'Ninguém estava com o veículo neste horário, segundo os registros.' when f.infraction_time is null then 'A multa está sem hora: confira a notificação antes de indicar.' when n > 1 then 'Há mais de um possível condutor.' when not coalesce(all_exact, false) then 'A locação não tem hora registrada: confirme com documentos.' when days then 'A empresa não informou o condutor deste período.' end);
end $$;
/** A equipe confirma o condutor, com a evidência usada. */
create or replace function public.assign_fine_driver(p_fine text, p_driver text, p_rental text, p_evidence text) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('fine_protocol', 'operate');
begin
  perform public.assert_org(v, 'fines', p_fine, 'Multa'); perform public.assert_org(v, 'clients', p_driver, 'Condutor');
  if p_rental is not null then perform public.assert_org(v, 'rentals', p_rental, 'Locação'); end if;
  if length(trim(coalesce(p_evidence, ''))) < 10 then raise exception 'Descreva a evidência (contrato, vistoria, troca).' using errcode = 'P0001'; end if;
  update public.fines set client_id = p_driver, rental_id = p_rental where id = p_fine;
  insert into public.fine_steps (organization_id, fine_id, kind, status, note, updated_by) values (v, p_fine, 'confirm_driver', 'ready', trim(p_evidence), (select auth.uid())) on conflict (fine_id, kind) do update set status = 'ready', note = excluded.note, updated_by = excluded.updated_by;
  perform public.log_action(v, 'fine_driver_assigned', 'fines', p_fine, jsonb_build_object('driver', p_driver, 'rental', p_rental, 'evidence', trim(p_evidence)));
end $$;
/** Etapas: abrir com prazo conferido, preparar e registrar envio só com protocolo real. */
create or replace function public.save_fine_step(p_fine text, p_kind text, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('fine_protocol', 'operate'); v_id uuid; s text := coalesce(nullif(p->>'status', ''), 'open');
begin
  perform public.assert_org(v, 'fines', p_fine, 'Multa');
  if s in ('sent', 'accepted', 'refused') and (length(trim(coalesce(p->>'protocol', ''))) < 4 or nullif(p->>'sentAt', '') is null) then raise exception 'Só registre como enviada com o protocolo ou recibo do órgão.' using errcode = 'P0001'; end if;
  insert into public.fine_steps (organization_id, fine_id, kind, status, due_on, due_checked_by, due_checked_at, draft, protocol, sent_at, proof_path, note, updated_by)
  values (v, p_fine, p_kind, s, nullif(p->>'dueOn', '')::date, case when (p->>'dueChecked')::boolean then (select auth.uid()) end, case when (p->>'dueChecked')::boolean then now() end, p->>'draft', nullif(trim(p->>'protocol'), ''), nullif(p->>'sentAt', '')::timestamptz, nullif(p->>'proofPath', ''), p->>'note', (select auth.uid()))
  on conflict (fine_id, kind) do update set status = excluded.status, due_on = coalesce(excluded.due_on, public.fine_steps.due_on), due_checked_by = coalesce(excluded.due_checked_by, public.fine_steps.due_checked_by), due_checked_at = coalesce(excluded.due_checked_at, public.fine_steps.due_checked_at), draft = coalesce(excluded.draft, public.fine_steps.draft),
    protocol = coalesce(excluded.protocol, public.fine_steps.protocol), sent_at = coalesce(excluded.sent_at, public.fine_steps.sent_at), proof_path = coalesce(excluded.proof_path, public.fine_steps.proof_path), note = coalesce(excluded.note, public.fine_steps.note), updated_by = excluded.updated_by returning id into v_id;
  perform public.log_action(v, 'fine_step_' || s, 'fine_steps', v_id::text, jsonb_build_object('kind', p_kind, 'protocol', p->>'protocol')); return v_id;
end $$;
/** Auto lido por OCR local ou digitado. O mesmo auto devolve a multa já cadastrada, sem repetir etapas. */
create or replace function public.register_fine(p jsonb) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('fine_protocol', 'operate'); v_id text; v_vehicle text; v_no text := upper(regexp_replace(coalesce(p->>'noticeNumber', ''), '[^0-9A-Za-z]', '', 'g'));
begin
  if length(v_no) < 4 then raise exception 'Informe o número do auto.' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('auto:' || v::text || v_no, 0));
  select id into v_id from public.fines where organization_id = v and upper(regexp_replace(notice_number, '[^0-9A-Za-z]', '', 'g')) = v_no limit 1;
  if v_id is not null then return v_id; end if;
  select id into v_vehicle from public.vehicles where organization_id = v and upper(plate) = upper(p->>'plate');
  if v_vehicle is null then raise exception 'Placa não encontrada na frota.' using errcode = 'P0002'; end if;
  insert into public.fines (organization_id, id, vehicle_id, notice_number, infraction_date, infraction_time, agency, place, description, due_date, amount, driver_id_deadline, notice_date, status)
  values (v, gen_random_uuid()::text, v_vehicle, v_no, (p->>'date')::date, nullif(p->>'time', ''), p->>'agency', p->>'place', coalesce(nullif(p->>'description', ''), 'Autuação'), coalesce(nullif(p->>'dueDate', '')::date, (p->>'date')::date + 60), coalesce((p->>'amount')::numeric, 0), nullif(p->>'indicateUntil', '')::date, nullif(p->>'noticeDate', '')::date, 'identify') returning id into v_id;
  insert into public.fine_steps (organization_id, fine_id, kind, due_on) select v, v_id, k, case when k = 'indicate_driver' then nullif(p->>'indicateUntil', '')::date end from unnest(array['confirm_driver', 'indicate_driver', 'payment']) k;
  perform public.log_action(v, 'fine_registered', 'fines', v_id); return v_id;
end $$;

revoke all on function public.save_clause(text, text, text), public.clause_action(uuid, text, text), public.save_amendment(text, text, text, uuid), public.approve_amendment(uuid), public.start_external_signature(text, text, text, text, jsonb), public.upload_external_signature(uuid, text, text), public.review_external_signature(uuid, jsonb), public.cancel_external_signature(uuid),
  public.fine_candidates(text), public.assign_fine_driver(text, text, text, text), public.save_fine_step(text, text, jsonb), public.register_fine(jsonb) from public, anon;
grant execute on function public.save_clause(text, text, text), public.clause_action(uuid, text, text), public.save_amendment(text, text, text, uuid), public.approve_amendment(uuid), public.start_external_signature(text, text, text, text, jsonb), public.upload_external_signature(uuid, text, text), public.review_external_signature(uuid, jsonb), public.cancel_external_signature(uuid),
  public.fine_candidates(text), public.assign_fine_driver(text, text, text, text), public.save_fine_step(text, text, jsonb), public.register_fine(jsonb) to authenticated;

-- ============================================================================
-- Emissão de contrato com campo vazio ou parcela diferente da locação é recusada (só com o módulo ligado)
-- ============================================================================
create or replace function public.reais_text(p numeric) returns text language sql immutable set search_path = '' as $$
  select translate(to_char(p, 'FM999,999,999,990.00'), ',.', '.,');
$$;
create or replace function public.contract_issue_guard() returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.rentals; v_price numeric; hole text;
begin
  if not public.org_module_on(new.organization_id, 'clause_review') then return new; end if;
  hole := substring(new.content from '\{\{[^}]{1,60}\}\}'); hole := coalesce(hole, substring(new.content from '\m(undefined|NaN|Invalid Date)\M'));
  if hole is not null then raise exception 'Contrato com campo sem preencher (%). Complete o cadastro e gere de novo.', left(hole, 60) using errcode = 'P0001'; end if;
  select * into r from public.rentals where id = new.rental_id and organization_id = new.organization_id;
  v_price := coalesce((r.billing->>'amount')::numeric, r.weekly_rate);
  if v_price > 0 and position(public.reais_text(v_price) in new.content) = 0 and position(replace(public.reais_text(v_price), '.', '') in new.content) = 0 then
    raise exception 'O valor da parcela (R$ %) não aparece no contrato. Confira a locação e gere de novo.', public.reais_text(v_price) using errcode = 'P0001'; end if;
  return new;
end $$;
drop trigger if exists contract_issue_guard on public.contracts;
create trigger contract_issue_guard before insert on public.contracts for each row execute function public.contract_issue_guard();
