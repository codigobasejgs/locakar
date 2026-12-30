-- Itens 13 (conciliação), 14 (Pix Automático), 15 (tarefas e atendimento), 16 (oficina por uso), 17 (vistoria comparada) e 18 (margem).
-- Aditiva; tudo depende de módulo ligado. Reversão: desligar os módulos.

-- ============================================================================
-- Dinheiro na parcela: mesma regra de src/lib/finance.ts, para funções do banco
-- ============================================================================
/** Entrada (positiva) ou estorno (negativo) numa parcela. `ref` repetida não conta de novo. Devolve: settled | partial | refunded | duplicate | not_found | cancelled | invalid. */
create or replace function public.receipt_cash(p_org uuid, p_rental text, p_receipt text, p_cents integer, p_at date, p_method text, p_ref text, p_by text, p_full boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; idx int; rec jsonb; v_cash jsonb; v_net numeric; v_open numeric; s text;
begin
  if coalesce(p_cents, 0) = 0 then return 'invalid'; end if;
  select * into r from public.rentals where id = p_rental and organization_id = p_org for update;
  if not found then return 'not_found'; end if;
  select i - 1, e into idx, rec from jsonb_array_elements(r.receipts) with ordinality as x(e, i) where e->>'id' = p_receipt;
  if idx is null then return 'not_found'; end if;
  v_cash := case when jsonb_typeof(rec->'cash') = 'array' then rec->'cash' else '[]'::jsonb end;
  if p_ref is not null and exists (select 1 from jsonb_array_elements(v_cash) c where c->>'ref' = p_ref and (c->>'amount')::numeric * p_cents > 0) then return 'duplicate'; end if;
  -- Baixa antiga sem histórico vira a primeira entrada.
  select coalesce(sum((c->>'amount')::numeric), 0) into v_net from jsonb_array_elements(v_cash) c;
  if coalesce((rec->>'paid')::boolean, false) and coalesce((rec->>'amountPaid')::numeric, (rec->>'amount')::numeric) > v_net then
    v_cash := v_cash || jsonb_build_object('id', p_receipt || ':baixa', 'at', coalesce(rec->>'paidAt', rec->>'dueDate'), 'amount', coalesce((rec->>'amountPaid')::numeric, (rec->>'amount')::numeric) - v_net, 'kind', 'payment', 'method', rec->>'paymentMethod');
    v_net := coalesce((rec->>'amountPaid')::numeric, (rec->>'amount')::numeric);
  end if;
  if p_cents > 0 then
    if coalesce((rec->>'paid')::boolean, false) then return 'already'; end if;
    if coalesce((rec->>'cancelled')::boolean, false) then return 'cancelled'; end if;
    v_open := (rec->>'amount')::numeric - v_net;
    v_cash := v_cash || jsonb_strip_nulls(jsonb_build_object('id', gen_random_uuid(), 'at', p_at, 'amount', p_cents / 100.0, 'kind', 'payment', 'method', p_method, 'ref', p_ref));
    if p_full or p_cents / 100.0 >= v_open then
      rec := rec || jsonb_build_object('cash', v_cash, 'paid', true, 'paidAt', p_at, 'amountPaid', v_net + p_cents / 100.0, 'paymentMethod', p_method, 'settledBy', p_by); s := 'settled';
    else rec := rec || jsonb_build_object('cash', v_cash); s := 'partial'; end if;
  else
    if v_net <= 0 then return 'invalid'; end if;
    v_cash := v_cash || jsonb_strip_nulls(jsonb_build_object('id', gen_random_uuid(), 'at', p_at, 'amount', greatest(p_cents / 100.0, -v_net), 'kind', 'refund', 'ref', p_ref));
    rec := (rec - 'paidAt' - 'amountPaid' - 'paymentMethod' - 'settledBy') || jsonb_build_object('cash', v_cash, 'paid', false); s := 'refunded';
  end if;
  update public.rentals set receipts = jsonb_set(receipts, array[idx::text], rec) where id = p_rental;
  return s;
end $$;
revoke all on function public.receipt_cash(uuid, text, text, integer, date, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.receipt_cash(uuid, text, text, integer, date, text, text, text, boolean) to service_role;

-- ============================================================================
-- 13. Conciliação
-- ============================================================================
create table if not exists public.provider_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null check (provider in ('asaas', 'infinitepay', 'mercadopago', 'pagbank', 'pagarme', 'pix', 'banco')),
  external_id text not null check (length(external_id) between 1 and 160),
  kind text not null default 'payment' check (kind in ('payment', 'refund', 'chargeback', 'chargeback_reversal', 'fee')),
  gross_cents integer not null, fee_cents integer check (fee_cents >= 0), net_cents integer,
  occurred_on date not null, available_on date, description text, payer text,
  source text not null check (source in ('webhook', 'import')),
  status text not null default 'pending' check (status in ('pending', 'matched', 'diverged', 'excess', 'ignored')),
  reason text, diff_cents integer,
  rental_id text references public.rentals(id) on delete set null, receipt_id text, transaction_id uuid references public.payment_transactions(id) on delete set null,
  decided_by uuid, decided_at timestamptz, note text, created_at timestamptz not null default now(),
  unique (organization_id, provider, external_id, kind)
);
create index if not exists provider_movements_status_idx on public.provider_movements (organization_id, status, occurred_on desc);
select public.secure_module_table('provider_movements', 'reconciliation');

/** Compara com o que o sistema sabe. Nunca dá baixa: só liga, aponta diferença ou deixa para uma pessoa. */
create or replace function public.match_movement_auto(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare m public.provider_movements; t public.payment_transactions; rec jsonb; v_expected integer; s text; why text; d integer;
begin
  select * into m from public.provider_movements where id = p_id for update;
  if m.status in ('matched', 'ignored') and m.decided_by is not null then return m.status; end if;
  -- Pix de chave fixa e linha de banco não identificam a parcela: alguém precisa confirmar.
  if m.provider in ('pix', 'banco') then return m.status; end if;
  select * into t from public.payment_transactions x where x.organization_id = m.organization_id and x.provider = m.provider and (x.provider_payment_id = m.external_id or x.transaction_nsu = m.external_id or x.nsu = m.external_id) order by (x.status = 'paid') desc limit 1;
  if not found then
    update public.provider_movements set status = 'pending', reason = 'Nenhuma cobrança do sistema tem esta identificação.' where id = p_id; return 'pending';
  end if;
  select e into rec from public.rentals r, jsonb_array_elements(r.receipts) e where r.id = t.rental_id and e->>'id' = t.receipt_id;
  if m.kind = 'payment' then
    v_expected := coalesce(t.paid_amount_cents, t.amount_cents); d := m.gross_cents - v_expected;
    if d <> 0 then s := 'diverged'; why := 'Valor do provedor diferente do registrado.';
    elsif t.status not in ('paid', 'refunded', 'partially_refunded', 'chargeback') then
      -- O banco só aceita uma cobrança paga por parcela: a segunda fica em aberto e aparece aqui.
      if coalesce((rec->>'paid')::boolean, false) then s := 'excess'; why := 'A parcela já tinha sido paga por outro meio: decida se devolve ou usa como crédito.';
      else s := 'diverged'; why := 'Pago no provedor e em aberto no sistema.'; end if;
    else s := 'matched'; end if;
  elsif m.kind in ('refund', 'chargeback') then
    if rec is not null and coalesce((rec->>'paid')::boolean, false) then s := 'diverged'; why := 'Dinheiro devolvido no provedor e parcela ainda paga no sistema.'; else s := 'matched'; end if;
  else s := 'matched'; end if;
  update public.provider_movements set status = s, reason = why, diff_cents = nullif(d, 0), transaction_id = t.id, rental_id = t.rental_id, receipt_id = t.receipt_id where id = p_id;
  return s;
end $$;

/** Extrato importado. Linha repetida completa tarifa e líquido que faltavam, sem duplicar. */
create or replace function public.import_movements(p_provider text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('reconciliation', 'finance'); r jsonb; v_id uuid; v_new integer := 0; v_dup integer := 0; v_err jsonb := '[]'; n integer; v_kind text;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 5000 then raise exception 'Envie de 1 a 5.000 linhas.' using errcode = 'P0001'; end if;
  for r, n in select value, ordinality from jsonb_array_elements(p_rows) with ordinality loop
    begin
      v_kind := coalesce(nullif(r->>'kind', ''), 'payment');
      insert into public.provider_movements (organization_id, provider, external_id, kind, gross_cents, fee_cents, net_cents, occurred_on, available_on, description, payer, source)
      values (v, p_provider, trim(r->>'externalId'), v_kind, (r->>'grossCents')::int, (r->>'feeCents')::int, coalesce((r->>'netCents')::int, (r->>'grossCents')::int - (r->>'feeCents')::int), (r->>'date')::date, nullif(r->>'availableOn', '')::date, left(r->>'description', 200), left(r->>'payer', 120), 'import')
      on conflict (organization_id, provider, external_id, kind) do nothing returning id into v_id;
      if v_id is null then
        v_dup := v_dup + 1;
        update public.provider_movements set fee_cents = coalesce(fee_cents, (r->>'feeCents')::int), net_cents = coalesce(net_cents, (r->>'netCents')::int, (r->>'grossCents')::int - (r->>'feeCents')::int), available_on = coalesce(available_on, nullif(r->>'availableOn', '')::date)
         where organization_id = v and provider = p_provider and external_id = trim(r->>'externalId') and kind = v_kind;
      else v_new := v_new + 1; perform public.match_movement_auto(v_id); end if;
    exception when others then v_err := v_err || jsonb_build_object('line', coalesce((r->>'line')::int, n), 'message', left(sqlerrm, 200));
    end;
  end loop;
  perform public.log_action(v, 'movements_imported', 'provider_movements', p_provider, jsonb_build_object('new', v_new, 'duplicates', v_dup, 'errors', jsonb_array_length(v_err)));
  return jsonb_build_object('created', v_new, 'duplicates', v_dup, 'errors', v_err);
end $$;

/** Decisão humana: ligar a uma parcela (com ou sem baixa), devolver ao caixa como estorno, ou ignorar com motivo. */
create or replace function public.resolve_movement(p_id uuid, p_action text, p_rental text default null, p_receipt text default null, p_note text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('reconciliation', 'finance'); m public.provider_movements; rec jsonb; s text; v_rental text; v_receipt text;
begin
  select * into m from public.provider_movements where id = p_id and organization_id = v for update;
  if not found then raise exception 'Lançamento não encontrado.' using errcode = 'P0002'; end if;
  if m.status = 'matched' and m.decided_by is not null then return 'matched'; end if;
  v_rental := coalesce(p_rental, m.rental_id); v_receipt := coalesce(p_receipt, m.receipt_id);
  if p_action = 'ignore' then
    if length(trim(coalesce(p_note, ''))) < 5 then raise exception 'Informe o motivo para ignorar.' using errcode = 'P0001'; end if;
    s := 'ignored';
  else
    perform public.assert_org(v, 'rentals', v_rental, 'Locação');
    select e into rec from public.rentals r, jsonb_array_elements(r.receipts) e where r.id = v_rental and e->>'id' = v_receipt;
    if rec is null then raise exception 'Parcela não encontrada.' using errcode = 'P0002'; end if;
    if p_action = 'settle' then
      if m.kind <> 'payment' then raise exception 'Só recebimentos dão baixa.' using errcode = 'P0001'; end if;
      case public.receipt_cash(v, v_rental, v_receipt, m.gross_cents, m.occurred_on, 'Conciliação · ' || m.provider, m.provider || ':' || m.external_id, 'Conciliação')
        when 'settled', 'partial', 'duplicate' then s := 'matched';
        when 'already' then s := 'excess';
        else raise exception 'Esta parcela não pode receber o pagamento.' using errcode = 'P0001';
      end case;
    elsif p_action = 'refund' then
      if m.kind not in ('refund', 'chargeback') then raise exception 'Este lançamento não é um estorno.' using errcode = 'P0001'; end if;
      perform public.receipt_cash(v, v_rental, v_receipt, -abs(m.gross_cents), m.occurred_on, null, m.provider || ':' || m.external_id, 'Conciliação'); s := 'matched';
    elsif p_action = 'link' then
      if length(trim(coalesce(p_note, ''))) < 5 then raise exception 'Explique por que a diferença está correta.' using errcode = 'P0001'; end if;
      s := 'matched';
    else raise exception 'Ação inválida.' using errcode = 'P0001';
    end if;
  end if;
  update public.provider_movements set status = s, rental_id = v_rental, receipt_id = v_receipt, note = nullif(trim(p_note), ''), decided_by = (select auth.uid()), decided_at = now(),
    reason = case when s = 'excess' then 'A parcela já estava paga: decida se devolve ou usa como crédito.' else reason end where id = p_id;
  perform public.log_action(v, 'movement_' || p_action, 'provider_movements', p_id::text, jsonb_build_object('rental', v_rental, 'receipt', v_receipt, 'note', p_note, 'result', s));
  return s;
end $$;

/** Confirmações dos provedores entram sozinhas na conciliação, em qualquer ordem e quantas vezes chegarem. */
create or replace function public.movement_from_transaction() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_ext text := coalesce(new.provider_payment_id, new.transaction_nsu, new.nsu, new.id::text);
begin
  if not public.org_module_on(new.organization_id, 'reconciliation') or new.provider not in ('asaas', 'infinitepay', 'mercadopago', 'pagbank', 'pagarme') then return null; end if;
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status is distinct from 'paid') then
    insert into public.provider_movements (organization_id, provider, external_id, kind, gross_cents, occurred_on, description, source) values (new.organization_id, new.provider, v_ext, 'payment', coalesce(new.paid_amount_cents, new.amount_cents), (coalesce(new.paid_at, now()) at time zone 'America/Sao_Paulo')::date, new.billing_type, 'webhook')
    on conflict do nothing returning id into v_id;
    if v_id is null then select id into v_id from public.provider_movements where organization_id = new.organization_id and provider = new.provider and external_id = v_ext and kind = 'payment'; end if;
    perform public.match_movement_auto(v_id);
  end if;
  if coalesce(new.refunded_cents, 0) > 0 and (tg_op = 'INSERT' or coalesce(old.refunded_cents, 0) = 0) then
    insert into public.provider_movements (organization_id, provider, external_id, kind, gross_cents, occurred_on, source) values (new.organization_id, new.provider, v_ext, 'refund', new.refunded_cents, public.sp_today(), 'webhook') on conflict do nothing returning id into v_id;
    if v_id is not null then perform public.match_movement_auto(v_id); end if;
  end if;
  return null;
end $$;
drop trigger if exists zz_movement_from_transaction on public.payment_transactions;
create trigger zz_movement_from_transaction after insert or update on public.payment_transactions for each row execute function public.movement_from_transaction();

-- ============================================================================
-- 14. Pix Automático (integração externa INATIVA nesta entrega)
-- ============================================================================
create table if not exists public.auto_pix_mandates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text not null references public.rentals(id) on delete cascade, client_id text not null references public.clients(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'active', 'refused', 'revoked', 'expired')),
  provider text not null default 'asaas', provider_ref text,
  max_cents integer not null check (max_cents > 0), valid_until date,
  consent_text text not null, consent_hash text not null, consented_at timestamptz, revoked_at timestamptz, revoked_by text, last_error text,
  created_by uuid, created_at timestamptz not null default now()
);
create unique index if not exists auto_pix_mandates_one_idx on public.auto_pix_mandates (rental_id) where status in ('pending', 'active');
create unique index if not exists auto_pix_mandates_ref_idx on public.auto_pix_mandates (provider, provider_ref) where provider_ref is not null;
create table if not exists public.auto_pix_charges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  mandate_id uuid not null references public.auto_pix_mandates(id) on delete cascade, rental_id text not null, receipt_id text not null,
  cents integer not null check (cents > 0), charge_on date not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'sent', 'paid', 'failed', 'cancelled')),
  provider_ref text, reason text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (mandate_id, receipt_id)
);
create table if not exists public.auto_pix_events (event_id text primary key, organization_id uuid not null references public.organizations(id) on delete cascade, kind text not null, received_at timestamptz not null default now());
select public.secure_module_table(t, 'auto_pix') from unnest(array['auto_pix_mandates', 'auto_pix_charges', 'auto_pix_events']) t;

create or replace function public.auto_pix_eligible(p_org uuid, p_rental text) returns text language plpgsql stable security definer set search_path = '' as $$
declare r public.rentals; c public.clients;
begin
  select * into r from public.rentals where id = p_rental and organization_id = p_org;
  if not found then return 'Locação não encontrada.'; end if;
  select * into c from public.clients where id = r.client_id;
  if r.status not in ('active', 'late') then return 'A locação não está em andamento.'; end if;
  if public.doc_norm(c.cpf) !~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$' then return 'O cliente não tem CPF ou CNPJ válido.'; end if;
  if r.billing is null then return 'Defina a periodicidade da cobrança na locação.'; end if;
  return null;
end $$;

create or replace function public.auto_pix_request(p_rental text, p_max_cents integer, p_until date, p_consent text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('auto_pix', 'finance'); why text; v_id uuid;
begin
  why := public.auto_pix_eligible(v, p_rental);
  if why is not null then raise exception '%', why using errcode = 'P0001'; end if;
  if length(trim(coalesce(p_consent, ''))) < 40 then raise exception 'O texto da autorização precisa dizer valor máximo, finalidade e como cancelar.' using errcode = 'P0001'; end if;
  insert into public.auto_pix_mandates (organization_id, rental_id, client_id, max_cents, valid_until, consent_text, consent_hash, created_by)
  select v, id, client_id, p_max_cents, p_until, trim(p_consent), encode(sha256(convert_to(trim(p_consent), 'UTF8')), 'hex'), (select auth.uid()) from public.rentals where id = p_rental returning id into v_id;
  perform public.log_action(v, 'auto_pix_requested', 'auto_pix_mandates', v_id::text, jsonb_build_object('rental', p_rental, 'max', p_max_cents));
  return v_id;
exception when unique_violation then raise exception 'Esta locação já tem uma autorização em aberto.' using errcode = '23505';
end $$;

/** Aviso do provedor (servidor). Repetido não muda nada; fora de ordem não reativa autorização encerrada. */
create or replace function public.auto_pix_event(p_event text, p_kind text, p_ref text, p jsonb default '{}'::jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare m public.auto_pix_mandates; ch public.auto_pix_charges; s text;
begin
  select * into m from public.auto_pix_mandates where provider_ref = p_ref or id::text = p_ref for update;
  if not found then return 'unknown'; end if;
  insert into public.auto_pix_events (event_id, organization_id, kind) values (p_event, m.organization_id, p_kind) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  if p_kind = 'authorized' and m.status = 'pending' then update public.auto_pix_mandates set status = 'active', consented_at = now(), provider_ref = coalesce(p->>'providerRef', provider_ref) where id = m.id; return 'active'; end if;
  if p_kind = 'refused' and m.status = 'pending' then update public.auto_pix_mandates set status = 'refused', last_error = left(p->>'reason', 300) where id = m.id; return 'refused'; end if;
  if p_kind = 'revoked' and m.status in ('pending', 'active') then
    update public.auto_pix_mandates set status = 'revoked', revoked_at = now(), revoked_by = 'cliente' where id = m.id;
    update public.auto_pix_charges set status = 'cancelled', reason = 'Autorização cancelada.', updated_at = now() where mandate_id = m.id and status = 'scheduled'; return 'revoked';
  end if;
  if p_kind in ('charge_paid', 'charge_failed') then
    select * into ch from public.auto_pix_charges where mandate_id = m.id and receipt_id = p->>'receiptId' for update;
    if not found or ch.status = 'paid' then return 'ignored'; end if;
    if p_kind = 'charge_paid' then
      s := public.receipt_cash(m.organization_id, m.rental_id, ch.receipt_id, coalesce((p->>'cents')::int, ch.cents), coalesce((p->>'date')::date, public.sp_today()), 'Pix Automático', 'autopix:' || ch.id, 'Pix Automático');
      update public.auto_pix_charges set status = 'paid', reason = case when s = 'already' then 'A parcela já estava paga por outro meio: confira a conciliação.' end, updated_at = now() where id = ch.id; return s;
    end if;
    update public.auto_pix_charges set status = 'failed', reason = left(p->>'reason', 300), updated_at = now() where id = ch.id; return 'failed';
  end if;
  return 'ignored';
end $$;

create or replace function public.auto_pix_schedule(p_mandate uuid, p_receipt text, p_on date) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('auto_pix', 'finance'); m public.auto_pix_mandates; rec jsonb; v_open integer; v_id uuid;
begin
  select * into m from public.auto_pix_mandates where id = p_mandate and organization_id = v for update;
  if not found then raise exception 'Autorização não encontrada.' using errcode = 'P0002'; end if;
  if m.status <> 'active' then raise exception 'A autorização não está ativa.' using errcode = 'P0001'; end if;
  if m.valid_until is not null and p_on > m.valid_until then raise exception 'A autorização vence antes desta cobrança.' using errcode = 'P0001'; end if;
  select e into rec from public.rentals r, jsonb_array_elements(r.receipts) e where r.id = m.rental_id and e->>'id' = p_receipt;
  if rec is null or coalesce((rec->>'paid')::boolean, false) or coalesce((rec->>'cancelled')::boolean, false) then raise exception 'A parcela não está em aberto.' using errcode = 'P0001'; end if;
  v_open := round(((rec->>'amount')::numeric - coalesce((select sum((c->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(rec->'cash') = 'array' then rec->'cash' else '[]' end) c), 0)) * 100);
  if v_open > m.max_cents then raise exception 'O valor passa do limite autorizado pelo cliente.' using errcode = 'P0001'; end if;
  insert into public.auto_pix_charges (organization_id, mandate_id, rental_id, receipt_id, cents, charge_on) values (v, m.id, m.rental_id, p_receipt, v_open, p_on) on conflict (mandate_id, receipt_id) do nothing returning id into v_id;
  return coalesce(v_id, (select id from public.auto_pix_charges where mandate_id = m.id and receipt_id = p_receipt));
end $$;

/** Última conferência, no instante do envio: autorização ativa e parcela ainda em aberto. */
create or replace function public.auto_pix_claim(p_charge uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare ch public.auto_pix_charges; m public.auto_pix_mandates; ok boolean;
begin
  select * into ch from public.auto_pix_charges where id = p_charge for update;
  if not found or ch.status <> 'scheduled' then return false; end if;
  select * into m from public.auto_pix_mandates where id = ch.mandate_id for share;
  ok := m.status = 'active' and public.org_module_on(ch.organization_id, 'auto_pix') and exists (select 1 from public.rentals r, jsonb_array_elements(r.receipts) e where r.id = ch.rental_id and e->>'id' = ch.receipt_id and not coalesce((e->>'paid')::boolean, false) and not coalesce((e->>'cancelled')::boolean, false));
  update public.auto_pix_charges set status = case when ok then 'sending' else 'cancelled' end, reason = case when not ok then case when m.status <> 'active' then 'Autorização cancelada antes do envio.' else 'A parcela já foi resolvida.' end end, updated_at = now() where id = p_charge;
  return ok;
end $$;
create or replace function public.auto_pix_revoke(p_mandate uuid, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('auto_pix', 'finance');
begin
  update public.auto_pix_mandates set status = 'revoked', revoked_at = now(), revoked_by = 'locadora', last_error = nullif(trim(p_reason), '') where id = p_mandate and organization_id = v and status in ('pending', 'active');
  if not found then raise exception 'Autorização não encontrada ou já encerrada.' using errcode = 'P0002'; end if;
  update public.auto_pix_charges set status = 'cancelled', reason = 'Autorização cancelada.', updated_at = now() where mandate_id = p_mandate and status = 'scheduled';
  perform public.log_action(v, 'auto_pix_revoked', 'auto_pix_mandates', p_mandate::text, jsonb_build_object('reason', p_reason));
end $$;

-- ============================================================================
-- 15. Atendimento assumido por pessoa e tarefas da equipe
-- ============================================================================
alter table public.whatsapp_conversations add column if not exists assigned_to uuid, add column if not exists assigned_at timestamptz, add column if not exists previous_mode text;
create table if not exists public.team_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  title text not null check (length(title) between 3 and 160), details text,
  area text not null default 'operation' check (area in ('operation', 'finance', 'legal', 'sales', 'maintenance')),
  status text not null default 'open' check (status in ('open', 'doing', 'waiting', 'done', 'cancelled')),
  assignee uuid, due_at timestamptz, next_action text,
  -- De onde veio: conversa, multa, caso, locação... {"type":"conversation","id":"..."}
  origin_type text, origin_id text, dedupe_key text,
  suggested_by text check (suggested_by in ('ai', 'rule')),
  created_by uuid, created_at timestamptz not null default now(), done_at timestamptz, updated_at timestamptz not null default now()
);
create unique index if not exists team_tasks_dedupe_idx on public.team_tasks (organization_id, dedupe_key) where dedupe_key is not null;
create index if not exists team_tasks_open_idx on public.team_tasks (organization_id, status, due_at);
select public.secure_module_table('team_tasks', 'team_inbox');
-- Tarefa jurídica ou financeira só aparece para quem tem o perfil (ou é o responsável).
drop policy if exists module_read on public.team_tasks;
create policy module_read on public.team_tasks for select to authenticated using (organization_id = public.current_org_id() and public.org_module_on(organization_id, 'team_inbox') and public.role_can('read')
  and (area not in ('finance', 'legal') or assignee = (select auth.uid()) or public.role_can('finance')));

create or replace function public.save_task(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.current_org_id(); v_id uuid; v_who uuid := nullif(p->>'assignee', '')::uuid;
begin
  if not (public.role_can('operate') or public.role_can('finance')) then raise exception 'Seu perfil não permite esta ação.' using errcode = '42501'; end if;
  perform public.require_module('team_inbox', case when public.role_can('operate') then 'operate' else 'finance' end);
  if v_who is not null and not exists (select 1 from public.memberships where organization_id = v and user_id = v_who) then raise exception 'O responsável precisa ser da equipe.' using errcode = 'P0001'; end if;
  if p_id is null then
    insert into public.team_tasks (organization_id, title, details, area, assignee, due_at, next_action, origin_type, origin_id, dedupe_key, suggested_by, created_by)
    values (v, trim(p->>'title'), p->>'details', coalesce(nullif(p->>'area', ''), 'operation'), v_who, nullif(p->>'dueAt', '')::timestamptz, p->>'nextAction', nullif(p->>'originType', ''), nullif(p->>'originId', ''), nullif(p->>'dedupeKey', ''), nullif(p->>'suggestedBy', ''), (select auth.uid()))
    on conflict (organization_id, dedupe_key) where dedupe_key is not null do update set updated_at = now() returning id into v_id;
  else
    update public.team_tasks set title = coalesce(nullif(trim(p->>'title'), ''), title), details = coalesce(p->>'details', details), area = coalesce(nullif(p->>'area', ''), area), assignee = case when p ? 'assignee' then v_who else assignee end,
      due_at = case when p ? 'dueAt' then nullif(p->>'dueAt', '')::timestamptz else due_at end, next_action = coalesce(p->>'nextAction', next_action), status = coalesce(nullif(p->>'status', ''), status),
      done_at = case when p->>'status' = 'done' then coalesce(done_at, now()) when p ? 'status' then null else done_at end, updated_at = now()
     where id = p_id and organization_id = v and (area not in ('finance', 'legal') or assignee = (select auth.uid()) or public.role_can('finance')) returning id into v_id;
    if v_id is null then raise exception 'Tarefa não encontrada.' using errcode = 'P0002'; end if;
  end if;
  perform public.log_action(v, 'task_saved', 'team_tasks', v_id::text, p - 'details');
  return v_id;
end $$;

/** Assumir a conversa: a partir daqui o robô não responde, mesmo que uma mensagem esteja sendo processada agora. */
create or replace function public.take_conversation(p_provider text, p_jid text, p_action text) returns text
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('team_inbox', 'operate'); c public.whatsapp_conversations; me uuid := (select auth.uid());
begin
  select * into c from public.whatsapp_conversations where organization_id = v and provider = p_provider and jid = p_jid for update;
  if not found then raise exception 'Conversa não encontrada.' using errcode = 'P0002'; end if;
  if p_action = 'take' then
    if c.assigned_to is not null and c.assigned_to <> me and not public.role_can('settings') then raise exception 'Outra pessoa já está atendendo esta conversa.' using errcode = '23P01'; end if;
    update public.whatsapp_conversations set previous_mode = case when mode <> 'human' then mode else previous_mode end, mode = 'human', assigned_to = me, assigned_at = now() where organization_id = v and provider = p_provider and jid = p_jid;
  elsif p_action = 'pause' then
    update public.whatsapp_conversations set previous_mode = case when mode <> 'human' then mode else previous_mode end, mode = 'human', assigned_to = null, assigned_at = null where organization_id = v and provider = p_provider and jid = p_jid;
  elsif p_action = 'release' then
    if c.previous_mode is null then raise exception 'Esta conversa não tinha atendimento automático.' using errcode = 'P0001'; end if;
    update public.whatsapp_conversations set mode = previous_mode, assigned_to = null, assigned_at = null where organization_id = v and provider = p_provider and jid = p_jid;
  else raise exception 'Ação inválida.' using errcode = 'P0001';
  end if;
  perform public.log_action(v, 'conversation_' || p_action, 'whatsapp_conversations', p_jid);
  return (select mode from public.whatsapp_conversations where organization_id = v and provider = p_provider and jid = p_jid);
end $$;

/** Conferência no instante do envio automático (servidor). Falso = uma pessoa assumiu. */
create or replace function public.bot_may_reply(p_org uuid, p_provider text, p_jid text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare m text;
begin
  select mode into m from public.whatsapp_conversations where organization_id = p_org and provider = p_provider and jid = p_jid for share;
  return coalesce(m, 'human') <> 'human';
end $$;

/** Pessoas da equipe para escolher responsável (e-mail e papel, só da própria locadora). */
create or replace function public.team_members() returns table (user_id uuid, email text, role text) language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email, m.role from public.memberships m join auth.users u on u.id = m.user_id where m.organization_id = public.current_org_id() and public.role_can('read') order by 2;
$$;
revoke all on function public.team_members() from public, anon;
grant execute on function public.team_members() to authenticated;

/** Um lembrete por assunto, canal e dia. Falso = já saiu. */
create table if not exists public.reminder_claims (organization_id uuid not null references public.organizations(id) on delete cascade, topic text not null, ref text not null, channel text not null, day date not null, created_at timestamptz not null default now(), primary key (organization_id, topic, ref, channel, day));
select public.secure_module_table('reminder_claims', 'team_inbox');
create or replace function public.claim_reminder(p_org uuid, p_topic text, p_ref text, p_channel text, p_day date) returns boolean language sql security definer set search_path = '' as $$
  with i as (insert into public.reminder_claims (organization_id, topic, ref, channel, day) values (p_org, p_topic, p_ref, p_channel, p_day) on conflict do nothing returning 1) select exists (select 1 from i);
$$;

-- ============================================================================
-- 16. Hodômetro com origem e qualidade; intervenção que ocupa o carro
-- ============================================================================
create table if not exists public.odometer_readings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  vehicle_id text not null references public.vehicles(id) on delete cascade,
  km integer not null check (km between 0 and 5000000), read_at timestamptz not null,
  source text not null check (source in ('inspection', 'rental', 'maintenance', 'telemetry', 'tenant', 'manual', 'swap')), source_ref text,
  quality text not null default 'ok' check (quality in ('ok', 'review', 'rejected')), reason text,
  reviewed_by uuid, reviewed_at timestamptz, created_by uuid, created_at timestamptz not null default now()
);
create unique index if not exists odometer_readings_ref_idx on public.odometer_readings (vehicle_id, source, source_ref) where source_ref is not null;
create index if not exists odometer_readings_vehicle_idx on public.odometer_readings (vehicle_id, read_at desc);
select public.secure_module_table('odometer_readings', 'predictive_maintenance');

/** Leitura nova. Menor que a anterior, salto impossível ou antiga: fica para revisão e não muda o hodômetro do carro. */
create or replace function public.add_odometer(p_org uuid, p_vehicle text, p_km integer, p_at timestamptz, p_source text, p_ref text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare last public.odometer_readings; nxt public.odometer_readings; v_q text := 'ok'; why text; d numeric;
begin
  perform pg_advisory_xact_lock(hashtextextended('km:' || p_vehicle, 0));
  if p_ref is not null and exists (select 1 from public.odometer_readings where vehicle_id = p_vehicle and source = p_source and source_ref = p_ref) then return 'duplicate'; end if;
  if p_at > now() + interval '10 minutes' then raise exception 'A leitura não pode ser no futuro.' using errcode = 'P0001'; end if;
  select * into last from public.odometer_readings where vehicle_id = p_vehicle and quality = 'ok' and read_at <= p_at order by read_at desc, km desc limit 1;
  select * into nxt from public.odometer_readings where vehicle_id = p_vehicle and quality = 'ok' and read_at > p_at order by read_at limit 1;
  if last.id is not null and p_km < last.km then v_q := 'review'; why := 'Menor que a leitura anterior (' || last.km || ' km).';
  elsif nxt.id is not null and p_km > nxt.km then v_q := 'review'; why := 'Maior que uma leitura mais nova (' || nxt.km || ' km).';
  elsif last.id is not null then
    d := greatest(extract(epoch from (p_at - last.read_at)) / 86400, 1);
    if (p_km - last.km) / d > 1500 then v_q := 'review'; why := 'Aumento de ' || (p_km - last.km) || ' km em ' || ceil(d) || ' dia(s).'; end if;
  end if;
  insert into public.odometer_readings (organization_id, vehicle_id, km, read_at, source, source_ref, quality, reason, created_by) values (p_org, p_vehicle, p_km, p_at, p_source, p_ref, v_q, why, (select auth.uid()));
  if v_q = 'ok' and nxt.id is null and p_at > now() - interval '30 days' then update public.vehicles set odometer = p_km where id = p_vehicle and coalesce(odometer, 0) < p_km; end if;
  return v_q;
end $$;
create or replace function public.record_odometer(p_vehicle text, p_km integer, p_at timestamptz, p_source text default 'manual') returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('predictive_maintenance', 'operate');
begin perform public.assert_org(v, 'vehicles', p_vehicle, 'Veículo'); return public.add_odometer(v, p_vehicle, p_km, p_at, p_source); end $$;
create or replace function public.review_odometer(p_id uuid, p_accept boolean, p_note text) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('predictive_maintenance', 'operate'); r public.odometer_readings;
begin
  if length(trim(coalesce(p_note, ''))) < 5 then raise exception 'Explique a decisão.' using errcode = 'P0001'; end if;
  update public.odometer_readings set quality = case when p_accept then 'ok' else 'rejected' end, reason = concat_ws(' · ', reason, trim(p_note)), reviewed_by = (select auth.uid()), reviewed_at = now() where id = p_id and organization_id = v and quality = 'review' returning * into r;
  if not found then raise exception 'Leitura não encontrada ou já revisada.' using errcode = 'P0002'; end if;
  -- Aceita como a mais nova: corrige o hodômetro do carro, para cima ou para baixo (troca de painel).
  if p_accept and not exists (select 1 from public.odometer_readings where vehicle_id = r.vehicle_id and quality = 'ok' and read_at > r.read_at) then
    update public.odometer_readings set quality = 'rejected', reason = concat_ws(' · ', reason, 'Substituída por leitura revisada') where vehicle_id = r.vehicle_id and quality = 'ok' and read_at < r.read_at and km > r.km;
    update public.vehicles set odometer = r.km where id = r.vehicle_id;
  end if;
  perform public.log_action(v, 'odometer_reviewed', 'odometer_readings', p_id::text, jsonb_build_object('accepted', p_accept));
end $$;

/** Propõe ou aprova a parada. Aprovada ocupa o carro e devolve as reservas atingidas. */
create or replace function public.plan_maintenance_block(p_maintenance text, p_action text, p_from timestamptz default null, p_to timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('predictive_maintenance', 'operate'); m public.maintenance; hit jsonb;
begin
  select * into m from public.maintenance where id = p_maintenance and organization_id = v for update;
  if not found then raise exception 'Serviço não encontrado.' using errcode = 'P0002'; end if;
  if p_action = 'propose' then
    if p_from is null or p_to is null or p_to <= p_from then raise exception 'Informe início e fim da parada.' using errcode = 'P0001'; end if;
    update public.maintenance set block_from = p_from, block_to = p_to, block_status = 'proposed' where id = p_maintenance; m.block_from := p_from; m.block_to := p_to;
  elsif p_action = 'approve' then
    if m.block_from is null then raise exception 'Defina o período da parada antes de aprovar.' using errcode = 'P0001'; end if;
    perform pg_advisory_xact_lock(hashtextextended('agenda:' || m.vehicle_id, 0));
    update public.maintenance set block_status = 'approved' where id = p_maintenance;
  elsif p_action = 'cancel' then update public.maintenance set block_status = 'cancelled' where id = p_maintenance; return '[]'::jsonb;
  else raise exception 'Ação inválida.' using errcode = 'P0001'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('kind', o.kind, 'id', o.ref_id, 'startAt', o.start_at, 'endAt', nullif(o.end_at, 'infinity'), 'clientId', o.client_id) order by o.start_at), '[]') into hit
    from public.vehicle_occupancy(v, m.block_from, m.block_to, m.vehicle_id) o where o.kind in ('reservation', 'rental', 'hold');
  perform public.log_action(v, 'maintenance_block_' || p_action, 'maintenance', p_maintenance, jsonb_build_object('affected', jsonb_array_length(hit)));
  return hit;
end $$;

-- ============================================================================
-- 17. Vistoria por ângulo, marcações e apontamentos
-- ============================================================================
create table if not exists public.inspection_photos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text not null references public.rentals(id) on delete cascade, stage text not null check (stage in ('delivery', 'return')),
  slot text not null check (length(slot) between 2 and 40), path text not null, sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- Gerado no aparelho: reenvio depois de queda de rede não duplica.
  upload_key text not null, taken_at timestamptz, created_by uuid, created_at timestamptz not null default now(),
  unique (organization_id, upload_key)
);
/** Marcações ficam fora da foto: o arquivo original nunca muda. */
create table if not exists public.photo_marks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  path text not null, x numeric not null check (x between 0 and 100), y numeric not null check (y between 0 and 100), r numeric not null default 6 check (r between 1 and 60), label text not null check (length(label) between 2 and 160),
  created_by uuid, created_at timestamptz not null default now()
);
create table if not exists public.inspection_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rental_id text not null references public.rentals(id) on delete cascade, slot text not null, description text not null check (length(description) >= 5),
  before_path text, after_path text, estimate_cents integer check (estimate_cents >= 0), estimate_path text,
  -- Diferença visual não decide culpa: nasce como "a conferir".
  status text not null default 'review' check (status in ('review', 'proposed', 'contested', 'accepted', 'dismissed')),
  contest_text text, decision text, decided_by uuid, decided_at timestamptz, created_by uuid, created_at timestamptz not null default now()
);
select public.secure_module_table(t, 'guided_inspection') from unnest(array['inspection_photos', 'photo_marks', 'inspection_findings']) t;

create or replace function public.add_inspection_photo(p_rental text, p_stage text, p_slot text, p_path text, p_sha text, p_key text, p_taken timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('guided_inspection', 'operate'); v_id uuid;
begin
  perform public.assert_org(v, 'rentals', p_rental, 'Locação');
  if split_part(p_path, '/', 1) not in (v::text, p_rental) or p_path like '%..%' then raise exception 'Arquivo fora da pasta da locadora.' using errcode = '42501'; end if;
  insert into public.inspection_photos (organization_id, rental_id, stage, slot, path, sha256, upload_key, taken_at, created_by) values (v, p_rental, p_stage, p_slot, p_path, p_sha, p_key, p_taken, (select auth.uid()))
  on conflict (organization_id, upload_key) do nothing returning id into v_id;
  return coalesce(v_id, (select id from public.inspection_photos where organization_id = v and upload_key = p_key));
end $$;
create or replace function public.mark_photo(p_path text, p_x numeric, p_y numeric, p_r numeric, p_label text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('guided_inspection', 'operate'); v_id uuid;
begin
  if not exists (select 1 from public.inspection_photos where organization_id = v and path = p_path) and not exists (select 1 from public.tenant_inspections t, jsonb_array_elements(t.photos) p where t.organization_id = v and p->>'path' = p_path) then raise exception 'Foto não encontrada.' using errcode = 'P0002'; end if;
  insert into public.photo_marks (organization_id, path, x, y, r, label, created_by) values (v, p_path, p_x, p_y, p_r, trim(p_label), (select auth.uid())) returning id into v_id; return v_id;
end $$;
create or replace function public.save_finding(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('guided_inspection', 'operate'); f public.inspection_findings; v_id uuid; a text := p->>'action';
begin
  if p_id is null then
    perform public.assert_org(v, 'rentals', p->>'rentalId', 'Locação');
    insert into public.inspection_findings (organization_id, rental_id, slot, description, before_path, after_path, estimate_cents, created_by) values (v, p->>'rentalId', p->>'slot', trim(p->>'description'), nullif(p->>'beforePath', ''), nullif(p->>'afterPath', ''), (p->>'estimateCents')::int, (select auth.uid())) returning id into v_id;
  else
    select * into f from public.inspection_findings where id = p_id and organization_id = v for update;
    if not found then raise exception 'Apontamento não encontrado.' using errcode = 'P0002'; end if;
    if a in ('accept', 'dismiss', 'propose', 'answer') and length(trim(coalesce(p->>'text', ''))) < 5 then raise exception 'Escreva a justificativa.' using errcode = 'P0001'; end if;
    if a = 'propose' and f.status = 'review' then
      if coalesce((p->>'estimateCents')::int, f.estimate_cents) is null then raise exception 'Informe o orçamento antes de apresentar ao locatário.' using errcode = 'P0001'; end if;
      if f.after_path is null then raise exception 'Falta a foto da devolução deste ponto.' using errcode = 'P0001'; end if;
      update public.inspection_findings set status = 'proposed', estimate_cents = coalesce((p->>'estimateCents')::int, estimate_cents), estimate_path = coalesce(nullif(p->>'estimatePath', ''), estimate_path) where id = p_id;
    elsif a = 'contest' and f.status = 'proposed' then update public.inspection_findings set status = 'contested', contest_text = trim(p->>'text') where id = p_id;
    elsif a = 'answer' and f.status = 'contested' then update public.inspection_findings set status = 'proposed', decision = concat_ws(E'\n', decision, trim(p->>'text')) where id = p_id;
    elsif a = 'accept' and f.status = 'proposed' then update public.inspection_findings set status = 'accepted', decision = concat_ws(E'\n', decision, trim(p->>'text')), decided_by = (select auth.uid()), decided_at = now() where id = p_id;
    elsif a = 'dismiss' and f.status <> 'accepted' then update public.inspection_findings set status = 'dismissed', decision = concat_ws(E'\n', decision, trim(p->>'text')), decided_by = (select auth.uid()), decided_at = now() where id = p_id;
    else raise exception 'Esta etapa não se aplica ao apontamento.' using errcode = 'P0001';
    end if;
    v_id := p_id;
  end if;
  perform public.log_action(v, 'finding_' || coalesce(a, 'created'), 'inspection_findings', v_id::text, p - 'text');
  return v_id;
end $$;

-- ============================================================================
-- 18. Dados que faltavam para a margem real
-- ============================================================================
alter table public.vehicles add column if not exists in_service_on date, add column if not exists sold_on date, add column if not exists sold_value numeric check (sold_value >= 0),
  add column if not exists residual_value numeric check (residual_value >= 0), add column if not exists useful_months integer check (useful_months between 1 and 240);

-- ============================================================================
-- Permissões
-- ============================================================================
revoke all on function public.match_movement_auto(uuid), public.movement_from_transaction(), public.auto_pix_eligible(uuid, text), public.auto_pix_event(text, text, text, jsonb), public.auto_pix_claim(uuid), public.bot_may_reply(uuid, text, text), public.claim_reminder(uuid, text, text, text, date), public.add_odometer(uuid, text, integer, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.auto_pix_eligible(uuid, text), public.auto_pix_event(text, text, text, jsonb), public.auto_pix_claim(uuid), public.bot_may_reply(uuid, text, text), public.claim_reminder(uuid, text, text, text, date), public.add_odometer(uuid, text, integer, timestamptz, text, text), public.match_movement_auto(uuid) to service_role;
revoke all on function public.import_movements(text, jsonb), public.resolve_movement(uuid, text, text, text, text), public.auto_pix_request(text, integer, date, text), public.auto_pix_schedule(uuid, text, date), public.auto_pix_revoke(uuid, text), public.save_task(uuid, jsonb), public.take_conversation(text, text, text),
  public.record_odometer(text, integer, timestamptz, text), public.review_odometer(uuid, boolean, text), public.plan_maintenance_block(text, text, timestamptz, timestamptz), public.add_inspection_photo(text, text, text, text, text, text, timestamptz), public.mark_photo(text, numeric, numeric, numeric, text), public.save_finding(uuid, jsonb) from public, anon;
grant execute on function public.import_movements(text, jsonb), public.resolve_movement(uuid, text, text, text, text), public.auto_pix_request(text, integer, date, text), public.auto_pix_schedule(uuid, text, date), public.auto_pix_revoke(uuid, text), public.save_task(uuid, jsonb), public.take_conversation(text, text, text),
  public.record_odometer(text, integer, timestamptz, text), public.review_odometer(uuid, boolean, text), public.plan_maintenance_block(text, text, timestamptz, timestamptz), public.add_inspection_photo(text, text, text, text, text, text, timestamptz), public.mark_photo(text, numeric, numeric, numeric, text), public.save_finding(uuid, jsonb) to authenticated;
