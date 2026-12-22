-- Finalizar/cancelar libera o vínculo operacional pelo trigger release_vehicle_after_rental.
-- Excluir não pode apagar histórico em cascata nem separar a cobrança da parcela no JSON.
begin;

create or replace function public.guard_rental_removal() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  removed text[];
  protected_payment boolean;
  protected_proof boolean;
begin
  if tg_op = 'DELETE' then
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
revoke all on function public.guard_rental_removal() from public, anon, authenticated;
drop trigger if exists guard_rental_removal on public.rentals;
create trigger guard_rental_removal before delete or update of receipts on public.rentals
  for each row execute function public.guard_rental_removal();

commit;
