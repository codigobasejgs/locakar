-- Preparação para voltar à versão anterior do site, que não conhece a fila de avisos (item 05). Só o servidor executa.
begin;

/**
 * Registra no histórico antigo o que pode já ter chegado (sem confirmação) e encerra o que ainda não saiu.
 * A versão anterior confere esse histórico antes de avisar o cliente; o que era pendente ela replaneja a partir dos dados.
 * p_apply = false devolve só a contagem.
 */
create or replace function public.prepare_rollback(p_apply boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_unsure int; v_wait int; v_run int;
begin
  select count(*) filter (where status = 'uncertain'), count(*) filter (where status = 'pending'), count(*) filter (where status = 'running') into v_unsure, v_wait, v_run from public.jobs where kind like 'alerts.%';
  if p_apply then
    if v_run > 0 then raise exception 'Há % envio(s) em andamento. Espere terminar.', v_run using errcode = 'P0001'; end if;
    insert into public.email_log (organization_id, kind, to_email, subject, status, alert_keys, provider_id, error)
    select j.organization_id, case j.kind when 'alerts.client' then 'alert_client' else 'charge' end, 'fila:' || coalesce(j.payload->>'channel', 'canal'), 'Envio sem confirmação (não repetir)', 'sent',
           case j.kind when 'alerts.client' then array(select jsonb_array_elements_text(j.payload->'keys')) else array['charge:' || (j.payload->>'receiptId') || ':' || (j.payload->>'day')] end, 'job:' || j.id::text, 'Sem confirmação do provedor; registrado ao voltar de versão.'
      from public.jobs j where j.status = 'uncertain' and j.kind in ('alerts.client', 'alerts.charge') and not exists (select 1 from public.email_log e where e.provider_id = 'job:' || j.id::text);
    update public.jobs set status = 'cancelled', finished_at = now(), last_error = 'Encerrado ao voltar para a versão anterior.' where status = 'pending' and kind like 'alerts.%';
  end if;
  return jsonb_build_object('semConfirmacao', v_unsure, 'pendentes', v_wait, 'emAndamento', v_run, 'aplicado', p_apply);
end $$;
revoke all on function public.prepare_rollback(boolean) from public, anon, authenticated;
grant execute on function public.prepare_rollback(boolean) to service_role;

commit;
