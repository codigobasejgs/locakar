-- Locação sem data final e parcelas criadas uma por vez, até o dono finalizar.
-- Só vale para locações com billing.rolling = true; as antigas (grade inteira) não mudam aqui.
begin;

alter table public.rentals alter column end_date drop not null;

create or replace function public.sp_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

-- Mesma regra de advanceReceipts (src/lib/billing.ts): uma parcela em aberto a vencer, mais as já vencidas.
create or replace function public.rolling_receipts(p_rental text, p_billing jsonb, p_receipts jsonb, p_end date, p_today date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_out jsonb := coalesce(p_receipts, '[]'::jsonb);
  v_first date := (p_billing->>'firstDue')::date;
  v_reminder date := p_today + case when p_billing->>'autoSend' = 'true' then least(30, greatest(0, coalesce((p_billing->>'remindDaysBefore')::numeric, 0)))::int else 0 end;
  v_until date := least((p_billing->>'until')::date, p_end); -- least ignora nulos
  v_step interval := case p_billing->>'period'
    when 'daily' then interval '1 day' when 'weekly' then interval '7 days' when 'biweekly' then interval '15 days'
    when 'monthly' then interval '1 month' when 'quarterly' then interval '3 months'
    when 'semiannual' then interval '6 months' when 'annual' then interval '12 months' end;
  v_due date;
  v_id text;
  v_added int := 0;
begin
  if p_billing->>'rolling' is distinct from 'true' or v_first is null or v_step is null then return v_out; end if;
  for n in 0..3999 loop
    exit when v_added >= 400;
    continue when exists (select 1 from jsonb_array_elements(v_out) x where x->>'n' = n::text);
    v_due := (v_first + v_step * n)::date; -- sempre a partir da primeira: sem desvio de fim de mês
    exit when v_due > v_until;
    continue when coalesce(p_billing->'excludedDates', '[]'::jsonb) ? v_due::text;
    -- Já existe uma em aberto a vencer e o lembrete da próxima ainda não precisa sair.
    exit when v_due > v_reminder and exists (select 1 from jsonb_array_elements(v_out) x
      where x->>'paid' is distinct from 'true' and x->>'cancelled' is distinct from 'true' and (x->>'dueDate')::date >= p_today);
    v_id := p_rental || '-r' || (n + 1);
    if exists (select 1 from jsonb_array_elements(v_out) x where x->>'id' = v_id) then v_id := gen_random_uuid()::text; end if;
    v_out := v_out || jsonb_build_object('id', v_id, 'n', n, 'dueDate', v_due::text, 'amount', (p_billing->>'amount')::numeric, 'paid', false);
    v_added := v_added + 1;
  end loop;
  return v_out;
end $$;

-- Qualquer gravação (painel, webhook de pagamento, WhatsApp) já devolve a locação com a próxima parcela.
create or replace function public.advance_open_rental() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status in ('finished', 'cancelled') then
    if new.end_date is null then new.end_date := greatest(new.start_date, public.sp_today()); end if;
  else
    new.receipts := public.rolling_receipts(new.id, new.billing, new.receipts, new.end_date, public.sp_today());
  end if;
  return new;
end $$;
drop trigger if exists advance_open_rental on public.rentals;
create trigger advance_open_rental before insert or update of receipts, billing, status, end_date on public.rentals
  for each row execute function public.advance_open_rental();

-- Chamada diária do servidor: a parcela atual venceu, nasce a próxima. Idempotente.
create or replace function public.advance_open_rentals() returns int
language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  update public.rentals r set receipts = r.receipts
   where r.billing->>'rolling' = 'true' and r.status not in ('finished', 'cancelled')
     and public.rolling_receipts(r.id, r.billing, r.receipts, r.end_date, public.sp_today()) is distinct from r.receipts;
  get diagnostics v = row_count;
  return v;
end $$;

revoke all on function public.advance_open_rental(), public.advance_open_rentals() from public, anon, authenticated;
revoke all on function public.sp_today(), public.rolling_receipts(text, jsonb, jsonb, date, date) from public, anon;
grant execute on function public.sp_today(), public.rolling_receipts(text, jsonb, jsonb, date, date) to authenticated, service_role;
grant execute on function public.advance_open_rentals() to service_role;

commit;
