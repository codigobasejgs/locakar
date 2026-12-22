-- Exclusão definitiva de locação pelo PROPRIETÁRIO, mesmo com parcelas pagas, cobranças ou contrato (assinado ou não).
-- Só pela função abaixo, chamada pelo servidor depois de encerrar cobranças e assinaturas externas.
-- Antes de apagar, guarda uma cópia completa em deleted_rentals (recuperação/prova). Demais papéis não excluem locação.
begin;

create table if not exists public.deleted_rentals (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id       text not null,
  txid            text not null default pg_current_xact_id()::text,
  deleted_by      uuid,
  deleted_at      timestamptz not null default now(),
  summary         jsonb not null,
  snapshot        jsonb not null
);
create index if not exists deleted_rentals_org_idx on public.deleted_rentals (organization_id, deleted_at desc);
create index if not exists deleted_rentals_rental_idx on public.deleted_rentals (rental_id);
alter table public.deleted_rentals enable row level security;
revoke all on public.deleted_rentals from public, anon, authenticated;
grant all on public.deleted_rentals to service_role;
-- O proprietário vê o resumo; a cópia completa (contrato, assinatura, selfie) só pelo servidor. Ninguém grava pela API.
grant select (id, organization_id, rental_id, txid, deleted_by, deleted_at, summary) on public.deleted_rentals to authenticated;
drop policy if exists owner_read on public.deleted_rentals;
create policy owner_read on public.deleted_rentals for select to authenticated
  using (organization_id = (select public.current_org_id()) and (select public.current_org_role()) = 'owner');

-- Mesmo corpo de 20260927000000_selfie_alerts.sql; muda só o DELETE.
create or replace function public.contracts_guard() returns trigger
language plpgsql set search_path = '' as $$
declare via_api boolean := current_user in ('authenticated', 'anon');
begin
  if tg_op = 'INSERT' then
    new.content_hash := encode(extensions.digest(convert_to(new.content, 'UTF8'), 'sha256'), 'hex');
    if via_api then
      new.status := 'pending';
      new.signed_name := null; new.signed_cpf := null; new.signature := null; new.selfie := null;
      new.signed_at := null; new.signed_ip := null; new.signed_user_agent := null;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    -- Exceção: exclusão da locação pelo proprietário, na mesma transação que arquivou o contrato.
    if old.status = 'signed' and not exists (
      select 1 from public.deleted_rentals d where d.rental_id = old.rental_id and d.txid = pg_current_xact_id()::text
    ) then
      raise exception 'Contrato assinado não pode ser excluído.' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if old.status = 'signed' then
    raise exception 'Contrato assinado não pode ser alterado.' using errcode = 'P0001';
  end if;
  if new.content is distinct from old.content or new.token is distinct from old.token
     or new.content_hash is distinct from old.content_hash or new.rental_id is distinct from old.rental_id then
    raise exception 'O conteúdo do contrato não pode ser alterado. Cancele e gere um novo.' using errcode = 'P0001';
  end if;
  if via_api and (new.status = 'signed' or new.signature is distinct from old.signature
                  or new.selfie is distinct from old.selfie or new.signed_at is distinct from old.signed_at) then
    raise exception 'A assinatura só pode ser registrada pelo cliente, no link de assinatura.' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end $$;

-- Mesmo corpo de 20261222115632_rental_link_guards.sql; muda só o início do DELETE.
create or replace function public.guard_rental_removal() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  removed text[];
  protected_payment boolean;
  protected_proof boolean;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.deleted_rentals d where d.rental_id = old.id and d.txid = pg_current_xact_id()::text) then
      return old;
    end if;
    if current_user = 'authenticated' and coalesce(public.current_org_role(), '') <> 'owner' then
      raise exception 'Somente o proprietário da locadora pode excluir uma locação. Use Liberar veículo.';
    end if;
    if exists (select 1 from public.contracts where rental_id = old.id) then
      raise exception 'Contrato vinculado. Abra a locação e use Liberar veículo para preservar o contrato.';
    end if;
    if old.delivery_inspection is not null or old.return_inspection is not null
       or exists (select 1 from public.tenant_inspections where rental_id = old.id) then
      raise exception 'Vistoria vinculada. Confira Vistorias na locação e use Liberar veículo.';
    end if;
    if exists (select 1 from public.vehicle_incidents where rental_id = old.id) then
      raise exception 'Ocorrência vinculada. Consulte Ocorrências e use Liberar veículo na locação.';
    end if;
  elsif new.receipts is not distinct from old.receipts then
    return new;
  end if;

  select array_agg(x->>'id'), bool_or(x->>'paid' = 'true'), bool_or(nullif(x->>'proofUrl','') is not null)
    into removed, protected_payment, protected_proof
    from jsonb_array_elements(old.receipts) x
   where tg_op = 'DELETE' or not exists (
     select 1 from jsonb_array_elements(new.receipts) y where y->>'id' = x->>'id'
   );
  if tg_op = 'UPDATE' and removed is null then return new; end if;
  if protected_payment then
    raise exception 'Parcela paga. Confira a baixa em Pagamentos. Para devolver o veículo, finalize a locação.';
  end if;
  if protected_proof or exists (select 1 from public.payment_receipts where rental_id = old.id
      and (tg_op = 'DELETE' or receipt_id = any(removed))) then
    raise exception 'Comprovante vinculado. Consulte Pagamentos. Finalizar a locação preserva o comprovante.';
  end if;
  if exists (select 1 from public.payment_transactions where rental_id = old.id
      and (tg_op = 'DELETE' or receipt_id = any(removed))) then
    raise exception 'Transação vinculada. Verifique a cobrança em Pagamentos e use o cancelamento em vez da exclusão.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create or replace function public.delete_rental_permanently(
  p_org uuid, p_user uuid, p_rental text, p_version timestamptz, p_force boolean default false, p_ip text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.rentals;
  v_summary jsonb;
begin
  -- Papel conferido no banco: nunca pelo que o painel informou.
  if not exists (
    select 1 from public.memberships m join public.organizations o on o.id = m.organization_id
     where m.user_id = p_user and m.organization_id = p_org and m.role = 'owner' and o.status in ('active', 'trial', 'past_due')
  ) then
    raise exception 'Somente o proprietário da locadora pode excluir uma locação.' using errcode = '42501';
  end if;
  select * into r from public.rentals where id = p_rental and organization_id = p_org for update;
  if not found then raise exception 'Locação não encontrada.' using errcode = 'P0002'; end if;
  if r.updated_at is distinct from p_version then
    raise exception 'A locação mudou depois que você abriu a tela. Recarregue e confira antes de excluir.' using errcode = '40001';
  end if;
  -- Cobrança ou assinatura ainda viva fora do sistema: só com confirmação explícita.
  if not p_force and (
    exists (select 1 from public.payment_transactions where rental_id = r.id and status in ('started', 'link_created', 'awaiting_confirmation'))
    or exists (select 1 from public.contract_signature_processes p join public.contracts c on c.id = p.contract_id
                where c.rental_id = r.id and p.status in ('sending', 'awaiting_signature', 'partially_signed'))
  ) then
    raise exception 'Há cobrança ou assinatura em aberto fora do sistema.' using errcode = '55000';
  end if;

  select jsonb_build_object(
    'client', (select name from public.clients where id = r.client_id),
    'vehicle', (select plate from public.vehicles where id = r.vehicle_id),
    'startDate', r.start_date, 'endDate', r.end_date, 'status', r.status,
    'installments', jsonb_array_length(r.receipts),
    'paidInstallments', (select count(*) from jsonb_array_elements(r.receipts) x where x->>'paid' = 'true'),
    'received', (select coalesce(sum(coalesce(x->>'amountPaid', x->>'amount')::numeric), 0) from jsonb_array_elements(r.receipts) x where x->>'paid' = 'true'),
    'contracts', (select count(*) from public.contracts where rental_id = r.id),
    'signedContracts', (select count(*) from public.contracts where rental_id = r.id and status = 'signed'),
    'transactions', (select count(*) from public.payment_transactions where rental_id = r.id),
    'proofs', (select count(*) from public.payment_receipts where rental_id = r.id),
    'incidents', (select count(*) from public.vehicle_incidents where rental_id = r.id),
    'inspections', (select count(*) from public.tenant_inspections where rental_id = r.id),
    'forced', p_force
  ) into v_summary;

  insert into public.deleted_rentals (organization_id, rental_id, deleted_by, summary, snapshot)
  values (p_org, r.id, p_user, v_summary, jsonb_build_object(
    'rental', to_jsonb(r),
    'contracts', (select coalesce(jsonb_agg(to_jsonb(c)), '[]') from public.contracts c where c.rental_id = r.id),
    'signatureProcesses', (select coalesce(jsonb_agg(to_jsonb(p)), '[]') from public.contract_signature_processes p join public.contracts c on c.id = p.contract_id where c.rental_id = r.id),
    'signers', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from public.contract_signers s join public.contract_signature_processes p on p.id = s.process_id join public.contracts c on c.id = p.contract_id where c.rental_id = r.id),
    'transactions', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.payment_transactions t where t.rental_id = r.id),
    'proofs', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.payment_receipts t where t.rental_id = r.id),
    'incidents', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.vehicle_incidents t where t.rental_id = r.id),
    'inspections', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.tenant_inspections t where t.rental_id = r.id)
  ));

  delete from public.contract_signature_processes p using public.contracts c where c.id = p.contract_id and c.rental_id = r.id;
  delete from public.contracts where rental_id = r.id;
  delete from public.charge_reminders where organization_id = p_org
    and receipt_id in (select x->>'id' from jsonb_array_elements(r.receipts) x);
  -- Transações, comprovantes, ocorrências e vistorias saem em cascata; e-mails e solicitações ficam sem o vínculo.
  delete from public.rentals where id = r.id;

  insert into public.audit_log (organization_id, actor_type, actor_id, action, entity, entity_id, details, ip_address)
  values (p_org, 'staff', p_user::text, 'rental.deleted_by_owner', 'rentals', r.id, v_summary, p_ip);
  return v_summary;
end $$;
revoke all on function public.delete_rental_permanently(uuid, uuid, text, timestamptz, boolean, text) from public, anon, authenticated;
grant execute on function public.delete_rental_permanently(uuid, uuid, text, timestamptz, boolean, text) to service_role;

commit;
