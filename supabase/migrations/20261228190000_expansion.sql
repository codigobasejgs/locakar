-- Itens 25 (telemetria), 27 (proprietários), 28 (fechamento), 29 (economia da plataforma) e 30 (fontes públicas).
-- Aditiva; depende de módulo ligado (29 é só do Super Admin). Reversão: desligar os módulos.

-- ============================================================================
-- Lançamentos de caixa: mesma regra de src/lib/finance.ts (paridade em scripts/sql/expansion.cjs)
-- ============================================================================
create or replace function public.cash_lines(p_org uuid, p_from date, p_to date)
returns table (event_key text, source text, on_date date, cents integer, principal_cents integer, extra_cents integer, rental_id text, receipt_id text, vehicle_id text, client_id text, unit_id uuid, cost_center_id uuid, base_date date, estimated boolean, label text)
language sql stable security definer set search_path = '' as $$
  with rc as (
    select r.id rental_id, r.vehicle_id, r.client_id, coalesce(r.unit_id, v.unit_id) unit_id, r.cost_center_id, e, round((e->>'amount')::numeric * 100)::int amount,
           case when jsonb_typeof(e->'cash') = 'array' then e->'cash' else '[]'::jsonb end cash
      from public.rentals r join public.vehicles v on v.id = r.vehicle_id cross join lateral jsonb_array_elements(r.receipts) e where r.organization_id = p_org
  ), mv as (
    select rc.*, m->>'id' mid, (m->>'at')::date at, round((m->>'amount')::numeric * 100)::int cents, m->>'kind' kind, o, false est from rc cross join lateral jsonb_array_elements(rc.cash) with ordinality x(m, o)
    union all
    select rc.*, (e->>'id') || ':baixa', coalesce(nullif(e->>'paidAt', ''), e->>'dueDate')::date, t.miss, 'payment', 9999, nullif(e->>'paidAt', '') is null or e->>'amountPaid' is null
      from rc cross join lateral (select round(coalesce((e->>'amountPaid')::numeric, (e->>'amount')::numeric) * 100)::int - coalesce((select sum(round((c->>'amount')::numeric * 100)) from jsonb_array_elements(rc.cash) c), 0)::int miss) t
     where coalesce((e->>'paid')::boolean, false) and t.miss > 0
  ), run as (
    select mv.*, coalesce(sum(cents) over w, 0)::int cum, first_value(at) over (partition by rental_id, e->>'id' order by o) first_at from mv window w as (partition by rental_id, e->>'id' order by o)
  )
  select (e->>'id') || ':' || mid, case when kind = 'refund' then 'refund' else 'receipt' end, at, cents, least(amount, cum) - least(amount, cum - cents), cents - (least(amount, cum) - least(amount, cum - cents)),
         rental_id, e->>'id', vehicle_id, client_id, unit_id, cost_center_id, first_at, est, coalesce(e->>'description', 'Parcela da locação') from run where at between p_from and p_to
  union all
  select 'expense:' || x.id, 'expense', x.date, -round(x.amount * 100)::int, 0, 0, null, null, x.vehicle_id, null, coalesce(x.unit_id, v.unit_id), x.cost_center_id, x.date, false, x.description from public.expenses x left join public.vehicles v on v.id = x.vehicle_id where x.organization_id = p_org and x.paid and x.date between p_from and p_to
  union all
  select 'maintenance:' || m.id, 'maintenance', m.date, -round(m.amount * 100)::int, 0, 0, null, null, m.vehicle_id, null, v.unit_id, null, m.date, false, m.description from public.maintenance m join public.vehicles v on v.id = m.vehicle_id
   where m.organization_id = p_org and m.status = 'done' and coalesce(m.amount, 0) <> 0 and m.date between p_from and p_to and not exists (select 1 from public.expenses e where e.maintenance_id = m.id and e.paid)
  union all
  select 'fine:' || f.id, 'fine', f.payment_date, -round(f.amount_paid * 100)::int, 0, 0, f.rental_id, null, f.vehicle_id, f.client_id, coalesce(f.unit_id, v.unit_id), null, f.payment_date, false, 'Multa ' || f.notice_number from public.fines f join public.vehicles v on v.id = f.vehicle_id
   where f.organization_id = p_org and f.paid_by = 'company' and coalesce(f.amount_paid, 0) <> 0 and f.payment_date between p_from and p_to;
$$;
revoke all on function public.cash_lines(uuid, date, date) from public, anon, authenticated; grant execute on function public.cash_lines(uuid, date, date) to service_role;

-- ============================================================================
-- 27. Proprietários e repasses
-- ============================================================================
create table if not exists public.owners (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(name) between 3 and 120), document text, email text, active boolean not null default true, created_at timestamptz not null default now()
);
create table if not exists public.ownership_shares (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  owner_id uuid not null references public.owners(id) on delete restrict, vehicle_id text not null references public.vehicles(id) on delete cascade,
  percent numeric(6, 3) not null check (percent > 0 and percent <= 100), basis text not null default 'revenue' check (basis in ('revenue', 'result')), valid_from date not null, valid_to date, created_by uuid, created_at timestamptz not null default now(), check (valid_to is null or valid_to >= valid_from)
);
create index if not exists ownership_shares_idx on public.ownership_shares (organization_id, vehicle_id);
create table if not exists public.owner_access (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, owner_id uuid not null references public.owners(id) on delete cascade,
  email text not null, user_id uuid, expires_at timestamptz not null, revoked_at timestamptz, invite_hash text, created_by uuid, created_at timestamptz not null default now()
);
create table if not exists public.payout_periods (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, month date not null check (extract(day from month) = 1),
  status text not null default 'approved' check (status in ('approved', 'paid')), total_cents integer not null, approved_by uuid, approved_at timestamptz not null default now(), paid_at date, payment_note text, unique (organization_id, month)
);
create table if not exists public.payout_lines (
  id bigint generated always as identity primary key, organization_id uuid not null references public.organizations(id) on delete cascade, period_id uuid not null references public.payout_periods(id) on delete cascade,
  owner_id uuid not null references public.owners(id), vehicle_id text not null, event_key text not null, on_date date not null, source text not null, base_cents integer not null, percent numeric(6, 3) not null, cents integer not null, adjustment boolean not null default false
);
create index if not exists payout_lines_event_idx on public.payout_lines (organization_id, owner_id, event_key);
select public.secure_module_table(t, 'owners', 'finance') from unnest(array['owners', 'ownership_shares', 'owner_access', 'payout_periods', 'payout_lines']) t;

create or replace function public.save_owner(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('owners', 'finance'); v_id uuid;
begin
  if p_id is null then insert into public.owners (organization_id, name, document, email) values (v, trim(p->>'name'), nullif(p->>'document', ''), lower(nullif(p->>'email', ''))) returning id into v_id;
  else update public.owners set name = trim(p->>'name'), document = nullif(p->>'document', ''), email = lower(nullif(p->>'email', '')), active = coalesce((p->>'active')::boolean, active) where id = p_id and organization_id = v returning id into v_id; if v_id is null then raise exception 'Proprietário não encontrado.' using errcode = 'P0002'; end if; end if;
  perform public.log_action(v, 'owner_saved', 'owners', v_id::text); return v_id;
end $$;
create or replace function public.set_share(p_owner uuid, p_vehicle text, p_percent numeric, p_basis text, p_from date, p_to date default null) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('owners', 'settings'); v_id uuid; d date;
begin
  perform public.assert_org(v, 'owners', p_owner::text, 'Proprietário'); perform public.assert_org(v, 'vehicles', p_vehicle, 'Veículo');
  perform pg_advisory_xact_lock(hashtextextended('share:' || p_vehicle, 0));
  if exists (select 1 from public.ownership_shares where owner_id = p_owner and vehicle_id = p_vehicle and valid_from <= coalesce(p_to, 'infinity'::date) and coalesce(valid_to, 'infinity'::date) >= p_from) then raise exception 'Este proprietário já tem percentual neste período. Encerre o atual antes.' using errcode = '23P01'; end if;
  -- A soma só muda nas datas em que alguma participação começa.
  for d in select p_from union select valid_from from public.ownership_shares where vehicle_id = p_vehicle and valid_from between p_from and coalesce(p_to, 'infinity'::date) loop
    if (select coalesce(sum(percent), 0) from public.ownership_shares where vehicle_id = p_vehicle and valid_from <= d and coalesce(valid_to, 'infinity'::date) >= d) + p_percent > 100 then raise exception 'A soma dos percentuais passa de 100%% em %.', to_char(d, 'DD/MM/YYYY') using errcode = 'P0001'; end if;
  end loop;
  insert into public.ownership_shares (organization_id, owner_id, vehicle_id, percent, basis, valid_from, valid_to, created_by) values (v, p_owner, p_vehicle, p_percent, p_basis, p_from, p_to, (select auth.uid())) returning id into v_id;
  perform public.log_action(v, 'share_set', 'ownership_shares', v_id::text, jsonb_build_object('percent', p_percent, 'from', p_from)); return v_id;
end $$;
create or replace function public.end_share(p_id uuid, p_to date) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('owners', 'settings');
begin
  if exists (select 1 from public.payout_periods where organization_id = v and month > p_to) then raise exception 'Já existe repasse aprovado depois desta data.' using errcode = 'P0001'; end if;
  update public.ownership_shares set valid_to = p_to where id = p_id and organization_id = v and (valid_to is null or valid_to > p_to); if not found then raise exception 'Participação não encontrada ou já encerrada.' using errcode = 'P0002'; end if;
  perform public.log_action(v, 'share_ended', 'ownership_shares', p_id::text, jsonb_build_object('to', p_to));
end $$;

/** Quanto cabe a cada dono, por lançamento, com o percentual vigente na data-base (estorno usa a data do pagamento original). Centavos: maior resto. */
create or replace function public.payout_target(p_org uuid, p_until date) returns table (owner_id uuid, vehicle_id text, event_key text, on_date date, source text, base_cents integer, percent numeric, cents integer)
language sql stable security definer set search_path = '' as $$
  with ev as (select * from public.cash_lines(p_org, coalesce((select min(valid_from) from public.ownership_shares where organization_id = p_org), p_until), p_until) where vehicle_id is not null),
  sh as (select ev.event_key, ev.on_date, ev.source, ev.vehicle_id, ev.cents base, s.owner_id, s.percent, ev.cents * s.percent / 100 raw, sum(s.percent) over (partition by ev.event_key) tot
           from ev join public.ownership_shares s on s.vehicle_id = ev.vehicle_id and ev.base_date between s.valid_from and coalesce(s.valid_to, 'infinity'::date) and (s.basis = 'result' or ev.source in ('receipt', 'refund'))),
  rk as (select sh.*, trunc(raw)::int t, row_number() over (partition by event_key order by abs(raw - trunc(raw)) desc, owner_id) n, base - sum(trunc(raw)::int) over (partition by event_key) rest from sh)
  select owner_id, vehicle_id, event_key, on_date, source, base, percent, case when tot = 100 then t + case when n <= abs(rest) then sign(rest)::int else 0 end else round(raw)::int end from rk;
$$;
/** Apuração do mês: o que ainda não foi fechado. Lançamento anterior que mudou entra como ajuste, uma vez. */
create or replace function public.payout_pending(p_org uuid, p_month date) returns table (owner_id uuid, vehicle_id text, event_key text, on_date date, source text, base_cents integer, percent numeric, cents integer, adjustment boolean)
language sql stable security definer set search_path = '' as $$
  with cur as (select * from public.payout_target(p_org, (p_month + interval '1 month' - interval '1 day')::date)),
  old as (select l.owner_id, l.vehicle_id, l.event_key, max(l.on_date) on_date, max(l.source) source, sum(l.base_cents)::int base_cents, max(l.percent) percent, sum(l.cents)::int cents from public.payout_lines l where l.organization_id = p_org group by 1, 2, 3)
  select coalesce(c.owner_id, o.owner_id), coalesce(c.vehicle_id, o.vehicle_id), coalesce(c.event_key, o.event_key), coalesce(c.on_date, o.on_date), coalesce(c.source, o.source), coalesce(c.base_cents, 0) - coalesce(o.base_cents, 0), coalesce(c.percent, o.percent), coalesce(c.cents, 0) - coalesce(o.cents, 0),
         o.event_key is not null or (c.on_date < p_month and exists (select 1 from public.payout_periods p where p.organization_id = p_org))
    from cur c full join old o on o.owner_id = c.owner_id and o.event_key = c.event_key where coalesce(c.cents, 0) <> coalesce(o.cents, 0);
$$;
create or replace function public.payout_preview(p_month date) returns table (owner_id uuid, vehicle_id text, event_key text, on_date date, source text, base_cents integer, percent numeric, cents integer, adjustment boolean) language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.require_module('owners', 'finance'); begin return query select * from public.payout_pending(v, p_month); end $$;
create or replace function public.approve_payout(p_month date) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('owners', 'settings'); v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('payout:' || v::text, 0));
  if p_month > date_trunc('month', public.sp_today())::date then raise exception 'Este mês ainda não começou.' using errcode = 'P0001'; end if;
  select id into v_id from public.payout_periods where organization_id = v and month = p_month; if v_id is not null then return v_id; end if;
  if exists (select 1 from public.payout_periods where organization_id = v and month > p_month) then raise exception 'Há um mês posterior já aprovado. O ajuste entra no próximo repasse.' using errcode = 'P0001'; end if;
  create temp table if not exists _pay on commit drop as select * from public.payout_pending(v, p_month) with no data;
  truncate _pay; insert into _pay select * from public.payout_pending(v, p_month);
  insert into public.payout_periods (organization_id, month, total_cents, approved_by) values (v, p_month, coalesce((select sum(cents) from _pay), 0), (select auth.uid())) returning id into v_id;
  insert into public.payout_lines (organization_id, period_id, owner_id, vehicle_id, event_key, on_date, source, base_cents, percent, cents, adjustment) select v, v_id, x.owner_id, x.vehicle_id, x.event_key, x.on_date, x.source, x.base_cents, x.percent, x.cents, x.adjustment from _pay x;
  perform public.log_action(v, 'payout_approved', 'payout_periods', v_id::text, jsonb_build_object('month', p_month)); return v_id;
end $$;
/** Registro de pagamento feito fora do sistema. Nenhuma transferência é enviada daqui. */
create or replace function public.mark_payout_paid(p_id uuid, p_on date, p_note text) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('owners', 'finance');
begin
  if length(trim(coalesce(p_note, ''))) < 3 then raise exception 'Informe o comprovante do pagamento.' using errcode = 'P0001'; end if;
  update public.payout_periods set status = 'paid', paid_at = p_on, payment_note = trim(p_note) where id = p_id and organization_id = v and status = 'approved'; if not found then raise exception 'Repasse não encontrado ou já pago.' using errcode = 'P0002'; end if;
  perform public.log_action(v, 'payout_paid', 'payout_periods', p_id::text);
end $$;
create or replace function public.grant_owner_access(p_owner uuid, p_email text, p_until timestamptz) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('owners', 'settings'); v_id uuid;
begin
  perform public.assert_org(v, 'owners', p_owner::text, 'Proprietário'); update public.owner_access set revoked_at = now() where owner_id = p_owner and lower(email) = lower(p_email) and revoked_at is null;
  if p_until <= now() then return null; end if;
  insert into public.owner_access (organization_id, owner_id, email, expires_at, created_by) values (v, p_owner, lower(trim(p_email)), p_until, (select auth.uid())) returning id into v_id; perform public.log_action(v, 'owner_access', 'owners', p_owner::text); return v_id;
end $$;
/**
 * Convite de uso único do parceiro externo (advogado ou proprietário). Só o e-mail não basta: se o provedor de login
 * aceitar conta sem confirmar o endereço, qualquer pessoa poderia se cadastrar com o e-mail de outra.
 */
create or replace function public.partner_invite(p_kind text, p_id uuid) returns text language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module(case p_kind when 'case' then 'legal_cases' else 'owners' end, 'settings'); t text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''); h text := encode(sha256(convert_to(t, 'UTF8')), 'hex');
begin
  if p_kind = 'case' then update public.case_access set invite_hash = h where id = p_id and organization_id = v and user_id is null and revoked_at is null and expires_at > now();
  else update public.owner_access set invite_hash = h where id = p_id and organization_id = v and user_id is null and revoked_at is null and expires_at > now(); end if;
  if not found then raise exception 'Este acesso já foi usado, encerrado ou venceu.' using errcode = 'P0001'; end if;
  perform public.log_action(v, 'partner_invite', p_kind, p_id::text); return t;
end $$;
create or replace function public.claim_partner_invite(p_token text) returns text language plpgsql security definer set search_path = '' as $$
declare u auth.users; h text := encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
begin
  select * into u from auth.users x where x.id = (select auth.uid());
  if u.id is null or u.email_confirmed_at is null then raise exception 'Confirme seu e-mail antes de usar o convite.' using errcode = 'P0001'; end if;
  update public.case_access set user_id = u.id, invite_hash = null where invite_hash = h and lower(email) = lower(u.email) and user_id is null and revoked_at is null and expires_at > now(); if found then return 'case'; end if;
  update public.owner_access set user_id = u.id, invite_hash = null where invite_hash = h and lower(email) = lower(u.email) and user_id is null and revoked_at is null and expires_at > now(); if found then return 'owner'; end if;
  raise exception 'Convite inválido, já usado ou de outro e-mail.' using errcode = 'P0001';
end $$;
revoke all on function public.partner_invite(text, uuid), public.claim_partner_invite(text) from public, anon;
grant execute on function public.partner_invite(text, uuid), public.claim_partner_invite(text) to authenticated;
/** Extrato do próprio proprietário: placa, data, base, percentual e valor. Sem locatário, contato ou trajeto. */
create or replace function public.my_owner_statement() returns jsonb language plpgsql security definer set search_path = '' as $$
declare u auth.users;
begin
  select * into u from auth.users x where x.id = (select auth.uid()); if u.id is null or u.email_confirmed_at is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('owner', o.name, 'organization', g.name, 'periods', (select coalesce(jsonb_agg(jsonb_build_object('month', p.month, 'status', p.status, 'paidAt', p.paid_at, 'totalCents', (select sum(l.cents) from public.payout_lines l where l.period_id = p.id and l.owner_id = o.id),
      'lines', (select jsonb_agg(jsonb_build_object('date', l.on_date, 'plate', v.plate, 'source', l.source, 'baseCents', l.base_cents, 'percent', l.percent, 'cents', l.cents, 'adjustment', l.adjustment) order by l.on_date) from public.payout_lines l left join public.vehicles v on v.id = l.vehicle_id where l.period_id = p.id and l.owner_id = o.id)) order by p.month desc), '[]') from public.payout_periods p where p.organization_id = o.organization_id and exists (select 1 from public.payout_lines l where l.period_id = p.id and l.owner_id = o.id))))
    from public.owner_access a join public.owners o on o.id = a.owner_id join public.organizations g on g.id = o.organization_id where a.user_id = u.id and a.revoked_at is null and a.expires_at > now() and public.org_module_on(o.organization_id, 'owners')), '[]');
end $$;

-- ============================================================================
-- 28. Fechamento contábil
-- ============================================================================
create table if not exists public.closing_periods (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, month date not null check (extract(day from month) = 1), layout text not null default 'FROTA-1.0',
  totals jsonb not null, sha256 text not null, status text not null default 'closed' check (status in ('closed', 'validated')), validated_name text, validated_at timestamptz, closed_by uuid, closed_at timestamptz not null default now(), unique (organization_id, month)
);
create table if not exists public.closing_lines (
  id bigint generated always as identity primary key, organization_id uuid not null references public.organizations(id) on delete cascade, period_id uuid not null references public.closing_periods(id) on delete cascade,
  event_key text not null, category text not null, on_date date not null, cents integer not null, unit_id uuid, cost_center_id uuid, vehicle_id text, rental_id text, client_id text, label text, adjustment boolean not null default false, estimated boolean not null default false
);
create index if not exists closing_lines_event_idx on public.closing_lines (organization_id, event_key, category);
create table if not exists public.account_map (organization_id uuid not null references public.organizations(id) on delete cascade, category text not null, account text not null, updated_by uuid, updated_at timestamptz not null default now(), primary key (organization_id, category));
select public.secure_module_table(t, 'closing', 'finance') from unnest(array['closing_periods', 'closing_lines', 'account_map']) t;
drop trigger if exists closing_lines_guard on public.closing_lines; create trigger closing_lines_guard before update on public.closing_lines for each row execute function public.immutable_row();

/** Lançamentos por natureza. Caução é passivo (não é receita); transferência entre pátios não gera valor. */
create or replace function public.closing_source(p_org uuid, p_from date, p_to date) returns table (event_key text, category text, on_date date, cents integer, unit_id uuid, cost_center_id uuid, vehicle_id text, rental_id text, client_id text, label text, estimated boolean)
language sql stable security definer set search_path = '' as $$
  with c as (select * from public.cash_lines(p_org, p_from, p_to))
  select event_key, case when source = 'refund' then 'refund' else 'rent' end, on_date, principal_cents, unit_id, cost_center_id, vehicle_id, rental_id, client_id, label, estimated from c where source in ('receipt', 'refund') and principal_cents <> 0
  union all select event_key, case when source = 'refund' then 'refund_charges' else 'late_charges' end, on_date, extra_cents, unit_id, cost_center_id, vehicle_id, rental_id, client_id, label, estimated from c where source in ('receipt', 'refund') and extra_cents <> 0
  union all select event_key, source, on_date, cents, unit_id, cost_center_id, vehicle_id, rental_id, client_id, label, estimated from c where source in ('expense', 'maintenance', 'fine')
  union all select 'deposit:' || d.id, case d.kind when 'received' then 'deposit_in' when 'refund' then 'deposit_out' when 'withhold' then 'deposit_withheld' else 'deposit_adjust' end, case when d.kind = 'withhold' then (d.resolved_at at time zone 'America/Sao_Paulo')::date else d.occurred_on end, case when d.kind = 'refund' then -d.cents else d.cents end, coalesce(r.unit_id, v.unit_id), r.cost_center_id, r.vehicle_id, r.id, r.client_id, coalesce(d.reason, 'Caução'), false
      from public.deposit_entries d join public.rentals r on r.id = d.rental_id join public.vehicles v on v.id = r.vehicle_id where d.organization_id = p_org and d.kind in ('received', 'refund', 'adjust', 'withhold') and d.status in ('done', 'approved') and case when d.kind = 'withhold' then (d.resolved_at at time zone 'America/Sao_Paulo')::date else d.occurred_on end between p_from and p_to
  union all select 'fee:' || m.id, 'provider_fee', m.occurred_on, -m.fee_cents, r.unit_id, r.cost_center_id, r.vehicle_id, m.rental_id, null, 'Tarifa ' || m.provider, false from public.provider_movements m left join public.rentals r on r.id = m.rental_id where m.organization_id = p_org and coalesce(m.fee_cents, 0) > 0 and m.status <> 'ignored' and m.occurred_on between p_from and p_to
  union all select 'payout:' || p.id || ':' || l.vehicle_id, 'owner_payout', p.paid_at, -sum(l.cents)::int, v.unit_id, null, l.vehicle_id, null, null, 'Repasse a proprietários', false from public.payout_periods p join public.payout_lines l on l.period_id = p.id left join public.vehicles v on v.id = l.vehicle_id where p.organization_id = p_org and p.status = 'paid' and p.paid_at between p_from and p_to group by p.id, p.paid_at, l.vehicle_id, v.unit_id having sum(l.cents) <> 0;
$$;
create or replace function public.closing_pending(p_org uuid, p_month date) returns table (event_key text, category text, on_date date, cents integer, unit_id uuid, cost_center_id uuid, vehicle_id text, rental_id text, client_id text, label text, estimated boolean, adjustment boolean)
language sql stable security definer set search_path = '' as $$
  with cur as (select * from public.closing_source(p_org, coalesce((select min(month) from public.closing_periods where organization_id = p_org), p_month), (p_month + interval '1 month' - interval '1 day')::date)),
  old as (select l.event_key, l.category, max(l.on_date) on_date, sum(l.cents)::int cents, (array_agg(l.unit_id order by l.id))[1] unit_id, (array_agg(l.cost_center_id order by l.id))[1] cost_center_id, max(l.vehicle_id) vehicle_id, max(l.rental_id) rental_id, max(l.client_id) client_id, max(l.label) label from public.closing_lines l where l.organization_id = p_org group by 1, 2)
  -- Lançamento já fechado mantém a unidade do evento, mesmo que o carro mude de pátio depois.
  select coalesce(c.event_key, o.event_key), coalesce(c.category, o.category), coalesce(c.on_date, o.on_date), coalesce(c.cents, 0) - coalesce(o.cents, 0), case when o.event_key is not null then o.unit_id else c.unit_id end, case when o.event_key is not null then o.cost_center_id else c.cost_center_id end, coalesce(c.vehicle_id, o.vehicle_id), coalesce(c.rental_id, o.rental_id), coalesce(c.client_id, o.client_id), coalesce(c.label, o.label), coalesce(c.estimated, false), o.event_key is not null or c.on_date < p_month
    from cur c full join old o on o.event_key = c.event_key and o.category = c.category where coalesce(c.cents, 0) <> coalesce(o.cents, 0);
$$;
create or replace function public.closing_preview(p_month date) returns table (event_key text, category text, on_date date, cents integer, unit_id uuid, cost_center_id uuid, vehicle_id text, rental_id text, client_id text, label text, estimated boolean, adjustment boolean) language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.require_module('closing', 'finance'); begin return query select * from public.closing_pending(v, p_month) x order by x.on_date, x.event_key, x.category; end $$;
create or replace function public.close_month(p_month date) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('closing', 'finance'); v_id uuid; t jsonb; h text;
begin
  perform pg_advisory_xact_lock(hashtextextended('closing:' || v::text, 0));
  select id into v_id from public.closing_periods where organization_id = v and month = p_month; if v_id is not null then return v_id; end if;
  if (p_month + interval '1 month')::date > public.sp_today() then raise exception 'O mês ainda não terminou.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.closing_periods where organization_id = v and month > p_month) then raise exception 'Há um mês posterior fechado. A diferença entra como ajuste no próximo fechamento.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.closing_periods where organization_id = v) and not exists (select 1 from public.closing_periods where organization_id = v and month = (p_month - interval '1 month')::date) then raise exception 'Feche os meses em ordem.' using errcode = 'P0001'; end if;
  v_id := gen_random_uuid();
  create temp table if not exists _clo on commit drop as select * from public.closing_pending(v, p_month) with no data;
  truncate _clo; insert into _clo select * from public.closing_pending(v, p_month);
  select jsonb_build_object('lines', count(*), 'cents', coalesce(sum(cents), 0), 'adjustments', count(*) filter (where adjustment), 'estimated', count(*) filter (where estimated),
    'byCategory', (select coalesce(jsonb_object_agg(category, s), '{}') from (select category, sum(cents) s from _clo group by 1) a), 'byUnit', (select coalesce(jsonb_object_agg(u, s), '{}') from (select coalesce(unit_id::text, 'sem_unidade') u, sum(cents) s from _clo group by 1) a)) into t from _clo;
  select encode(sha256(convert_to(coalesce(string_agg(concat_ws('|', event_key, category, on_date, cents, unit_id, cost_center_id), E'\n' order by event_key, category), ''), 'UTF8')), 'hex') into h from _clo;
  insert into public.closing_periods (id, organization_id, month, totals, sha256, closed_by) values (v_id, v, p_month, t, h, (select auth.uid()));
  insert into public.closing_lines (organization_id, period_id, event_key, category, on_date, cents, unit_id, cost_center_id, vehicle_id, rental_id, client_id, label, adjustment, estimated) select v, v_id, x.event_key, x.category, x.on_date, x.cents, x.unit_id, x.cost_center_id, x.vehicle_id, x.rental_id, x.client_id, x.label, x.adjustment, x.estimated from _clo x order by x.event_key, x.category;
  perform public.log_action(v, 'month_closed', 'closing_periods', v_id::text, jsonb_build_object('month', p_month, 'sha256', h)); return v_id;
end $$;
create or replace function public.closing_admin(p_action text, p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('closing', 'finance');
begin
  if p_action = 'validate' then update public.closing_periods set status = 'validated', validated_name = trim(p->>'name'), validated_at = now() where id = (p->>'id')::uuid and organization_id = v and length(trim(coalesce(p->>'name', ''))) >= 5; if not found then raise exception 'Informe quem conferiu o fechamento.' using errcode = 'P0001'; end if;
  elsif p_action = 'map' then insert into public.account_map (organization_id, category, account, updated_by) values (v, p->>'category', trim(p->>'account'), (select auth.uid())) on conflict (organization_id, category) do update set account = excluded.account, updated_by = excluded.updated_by, updated_at = now();
  else raise exception 'Ação inválida.' using errcode = 'P0001'; end if;
  perform public.log_action(v, 'closing_' || p_action, 'closing_periods', coalesce(p->>'id', p->>'category'), p);
end $$;

-- ============================================================================
-- 25. Última leitura de telemetria (somente leitura) · 29. Custos da plataforma · 30. Fontes públicas
-- ============================================================================
create table if not exists public.telemetry_snapshots (
  organization_id uuid not null references public.organizations(id) on delete cascade, vehicle_id text primary key references public.vehicles(id) on delete cascade,
  provider text not null default 'selsyn', read_at timestamptz, received_at timestamptz not null default now(), km integer check (km >= 0), moving boolean, status text not null default 'ok' check (status in ('ok', 'incomplete', 'unavailable')), error text
);
select public.secure_module_table('telemetry_snapshots', 'telemetry_exceptions', 'operate');
create or replace function public.save_telemetry(p_org uuid, p_vehicle text, p jsonb) returns text language plpgsql security definer set search_path = '' as $$
declare a timestamptz := nullif(p->>'readAt', '')::timestamptz; s text := case when p->>'error' is not null then 'unavailable' when a is null then 'incomplete' else 'ok' end; r text := s;
begin
  if not public.org_module_on(p_org, 'telemetry_exceptions') then return 'off'; end if;
  insert into public.telemetry_snapshots (organization_id, vehicle_id, read_at, km, moving, status, error) select p_org, id, a, (p->>'km')::int, (p->>'moving')::boolean, s, left(p->>'error', 200) from public.vehicles where id = p_vehicle and organization_id = p_org
  on conflict (vehicle_id) do update set received_at = now(), status = excluded.status, error = excluded.error, read_at = greatest(public.telemetry_snapshots.read_at, excluded.read_at), km = case when excluded.read_at >= coalesce(public.telemetry_snapshots.read_at, '-infinity') then coalesce(excluded.km, public.telemetry_snapshots.km) else public.telemetry_snapshots.km end, moving = case when excluded.read_at >= coalesce(public.telemetry_snapshots.read_at, '-infinity') then excluded.moving else public.telemetry_snapshots.moving end;
  -- Só leitura recente vira hodômetro, e passa pela mesma validação das demais.
  if s = 'ok' and p->>'km' is not null and a between now() - interval '24 hours' and now() + interval '5 minutes' and public.org_module_on(p_org, 'predictive_maintenance') then r := public.add_odometer(p_org, p_vehicle, (p->>'km')::int, a, 'telemetry', to_char(a at time zone 'UTC', 'YYYYMMDD')); end if;
  return r;
end $$;

alter table public.organizations add column if not exists is_internal boolean not null default false;
create table if not exists public.platform_costs (
  id uuid primary key default gen_random_uuid(), month date not null check (extract(day from month) = 1), kind text not null check (kind in ('storage', 'messages', 'ai', 'documents', 'support', 'gateway', 'infra', 'other')), organization_id uuid references public.organizations(id) on delete cascade,
  cents integer not null check (cents >= 0), source text not null check (length(source) >= 3), created_by uuid, created_at timestamptz not null default now()
);
alter table public.platform_costs enable row level security; revoke all on public.platform_costs from public, anon, authenticated; grant all on public.platform_costs to service_role;

create table if not exists public.public_source_cache (key text primary key, source text not null, data jsonb, fetched_at timestamptz, expires_at timestamptz, cooldown_until timestamptz, last_error text);
alter table public.public_source_cache enable row level security; revoke all on public.public_source_cache from public, anon, authenticated; grant all on public.public_source_cache to service_role;
create table if not exists public.fuel_prices (
  organization_id uuid not null references public.organizations(id) on delete cascade, week date not null, state text not null, city text not null default '', product text not null, unit text not null, average numeric(8, 3) not null check (average > 0), samples integer, file_name text not null, imported_at timestamptz not null default now(), imported_by uuid,
  primary key (organization_id, week, state, city, product)
);
select public.secure_module_table('fuel_prices', 'public_sources');
create or replace function public.import_fuel_prices(p_file text, p_rows jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('public_sources', 'operate'); n integer;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 5000 then raise exception 'Envie de 1 a 5.000 linhas.' using errcode = 'P0001'; end if;
  with x as (select distinct on (r->>'week', upper(r->>'state'), upper(coalesce(r->>'city', '')), upper(r->>'product')) r from jsonb_array_elements(p_rows) r), i as (
    insert into public.fuel_prices (organization_id, week, state, city, product, unit, average, samples, file_name, imported_by) select v, (r->>'week')::date, upper(r->>'state'), upper(coalesce(r->>'city', '')), upper(r->>'product'), r->>'unit', (r->>'average')::numeric, (r->>'samples')::int, left(p_file, 200), (select auth.uid()) from x
    on conflict (organization_id, week, state, city, product) do update set average = excluded.average, samples = excluded.samples, file_name = excluded.file_name, imported_at = now() where (public.fuel_prices.average, public.fuel_prices.samples) is distinct from (excluded.average, excluded.samples) returning 1)
  select count(*) into n from i;
  perform public.log_action(v, 'fuel_imported', 'fuel_prices', left(p_file, 100), jsonb_build_object('changed', n)); return jsonb_build_object('changed', n, 'received', jsonb_array_length(p_rows));
end $$;

/** Exclusão definitiva pelo proprietário também arquiva o que os módulos guardaram da locação. */
create or replace function public.archive_module_data() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.deleted_rentals set snapshot = snapshot || jsonb_build_object('modules', jsonb_build_object(
    'deposits', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.deposit_entries t where t.rental_id = old.id), 'possession', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.vehicle_possession t where t.rental_id = old.id), 'changes', (select coalesce(jsonb_agg(to_jsonb(t) - 'token'), '[]') from public.rental_changes t where t.rental_id = old.id),
    'disputes', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.disputes t where t.rental_id = old.id), 'agreements', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.agreements t where t.rental_id = old.id), 'findings', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.inspection_findings t where t.rental_id = old.id), 'photos', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.inspection_photos t where t.rental_id = old.id)))
   where rental_id = old.id and txid = pg_current_xact_id()::text;
  return old;
end $$;
drop trigger if exists ab_archive_module_data on public.rentals; create trigger ab_archive_module_data before delete on public.rentals for each row execute function public.archive_module_data();

revoke all on function public.payout_target(uuid, date), public.payout_pending(uuid, date), public.closing_source(uuid, date, date), public.closing_pending(uuid, date), public.save_telemetry(uuid, text, jsonb), public.archive_module_data() from public, anon, authenticated;
grant execute on function public.save_telemetry(uuid, text, jsonb) to service_role;
revoke all on function public.save_owner(uuid, jsonb), public.set_share(uuid, text, numeric, text, date, date), public.end_share(uuid, date), public.payout_preview(date), public.approve_payout(date), public.mark_payout_paid(uuid, date, text), public.grant_owner_access(uuid, text, timestamptz), public.my_owner_statement(), public.closing_preview(date), public.close_month(date), public.closing_admin(text, jsonb), public.import_fuel_prices(text, jsonb) from public, anon;
grant execute on function public.save_owner(uuid, jsonb), public.set_share(uuid, text, numeric, text, date, date), public.end_share(uuid, date), public.payout_preview(date), public.approve_payout(date), public.mark_payout_paid(uuid, date, text), public.grant_owner_access(uuid, text, timestamptz), public.my_owner_statement(), public.closing_preview(date), public.close_month(date), public.closing_admin(text, jsonb), public.import_fuel_prices(text, jsonb) to authenticated;
