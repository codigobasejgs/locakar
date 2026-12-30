-- Caução (item 12): comprovante repetido com outro valor ou em outra locação era ignorado em silêncio e a tela dizia "Pronto.".
-- Voltar: reaplicar a função deposit_move de 20261228150000_sales_operation.sql. Nenhum dado muda.
begin;

/** Lança movimento. `ref` torna a operação repetível: o mesmo comprovante ou aviso não conta duas vezes. */
create or replace function public.deposit_move(p_rental text, p_kind text, p_cents integer, p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v uuid := public.require_module('deposits', case when p_kind = 'withhold' then 'operate' else 'finance' end); t jsonb; v_ref text := nullif(trim(p->>'ref'), ''); d public.deposit_entries;
begin
  perform 1 from public.rentals where id = p_rental and organization_id = v for update;
  if not found then raise exception 'Locação não encontrada.' using errcode = 'P0002'; end if;
  if v_ref is not null then
    select * into d from public.deposit_entries where organization_id = v and kind = p_kind and ref = v_ref;
    -- Mesmo lançamento repetido (rede instável): devolve o que já existe. Outro valor ou outra locação: avisa, nunca finge que gravou.
    if found and d.rental_id = p_rental and d.cents = p_cents then return public.deposit_totals(v, p_rental); end if;
    if found then raise exception 'Este comprovante já foi lançado com outro valor ou em outra locação.' using errcode = 'P0001'; end if;
  end if;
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

commit;
