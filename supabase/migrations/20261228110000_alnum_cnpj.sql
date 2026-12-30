-- CNPJ alfanumérico (IN RFB 2.229/2024, inscrições a partir de 07/2026).
-- O documento continua nas colunas de texto existentes; muda só a forma de comparar:
-- tirar as letras transformaria dois CNPJs diferentes no mesmo número.
-- Reversão: reaplicar sign_contract de 20261013000100 e apagar o índice/função. Nenhum dado é alterado.

/** Forma única de CPF/CNPJ: maiúsculas e sem pontuação. CPF e textos antigos continuam comparados por dígitos. */
create or replace function public.doc_norm(p text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case when upper(regexp_replace(coalesce(p, ''), '[^0-9A-Za-z]', '', 'g')) ~ '^[0-9A-Z]{12}[0-9]{2}$'
              then upper(regexp_replace(p, '[^0-9A-Za-z]', '', 'g'))
              else regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') end;
$$;
grant execute on function public.doc_norm(text) to anon, authenticated, service_role;

-- Busca de cadastro repetido por documento dentro da locadora (importação e cadastro).
create index if not exists clients_org_doc_idx on public.clients (organization_id, (public.doc_norm(cpf)));

create or replace function public.sign_contract(
  p_token text, p_name text, p_cpf text, p_signature text, p_selfie text, p_ip text, p_user_agent text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.contracts; v_phone text;
begin
  if length(coalesce(p_token, '')) < 32 then raise exception 'Contrato não encontrado.' using errcode = 'P0002'; end if;
  select * into c from public.contracts where token = p_token for update;
  if not found then raise exception 'Contrato não encontrado.' using errcode = 'P0002'; end if;
  if c.status = 'signed' then raise exception 'Este contrato já foi assinado.' using errcode = 'P0001'; end if;
  if c.status <> 'pending' then raise exception 'Este contrato foi cancelado pela locadora.' using errcode = 'P0001'; end if;
  if c.expires_at is not null and c.expires_at < now() then
    raise exception 'O link de assinatura expirou. Peça um novo link à locadora.' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_name, ''))) < 5 then raise exception 'Informe seu nome completo.' using errcode = 'P0001'; end if;
  if public.doc_norm(p_cpf) <> public.doc_norm(c.client_cpf) or public.doc_norm(p_cpf) = '' then
    raise exception 'O CPF ou CNPJ informado não confere com o do contrato.' using errcode = 'P0001';
  end if;
  if p_selfie is null or p_selfie not like 'data:image/jpeg;base64,%' or length(p_selfie) < 2000 or length(p_selfie) > 600000 then
    raise exception 'Tire a selfie pela câmera para confirmar sua identidade.' using errcode = 'P0001';
  end if;
  if p_signature is null or p_signature not like 'data:image/png;base64,%' or length(p_signature) > 400000 then
    raise exception 'Assinatura inválida. Desenhe novamente.' using errcode = 'P0001';
  end if;

  update public.contracts set
    status = 'signed', signed_name = trim(p_name), signed_cpf = c.client_cpf, signature = p_signature, selfie = p_selfie,
    signed_at = now(), signed_ip = left(p_ip, 64), signed_user_agent = left(p_user_agent, 400)
  where id = c.id;

  select cl.phone into v_phone from public.rentals r join public.clients cl on cl.id = r.client_id where r.id = c.rental_id;

  return jsonb_build_object(
    'id', c.id, 'organizationId', c.organization_id, 'rentalId', c.rental_id, 'clientName', c.client_name, 'clientEmail', c.client_email,
    'clientPhone', v_phone, 'companyEmail', c.company_email, 'contentHash', c.content_hash,
    'signedName', trim(p_name), 'signedAt', now());
end $$;
revoke all on function public.sign_contract(text, text, text, text, text, text, text) from public;
grant execute on function public.sign_contract(text, text, text, text, text, text, text) to anon, authenticated;
