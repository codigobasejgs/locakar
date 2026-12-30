-- App do locatário: quem tem cadastro em mais de uma locadora recebia uma linha por cadastro, e o app ficava sem nome, CPF e pasta de envio.
-- O perfil passa a ser o do cadastro da locadora aberta, a mesma regra das demais visões (current_client_id).
-- Mesmas colunas: a versão anterior do site também passa a funcionar. Reversão: recriar a visão com "c.user_id = (select auth.uid())".
begin;
create or replace view public.tenant_profile as
  select c.id, c.name, c.cpf, c.doc_type, c.rg, c.email, c.phone, c.backup_phone,
         c.km_daily, c.km_monthly, c.cep, c.state, c.city, c.street, c.number,
         c.complement, c.neighborhood, c.cnh_expiry, c.cnh_number, c.cnh_category,
         c.cnh_front_url, c.cnh_back_url, c.cnh_pdf_url, c.address_proof_url
    from public.clients c
   where c.id = public.current_client_id() and c.user_id = (select auth.uid());
revoke all on public.tenant_profile from anon;
grant select on public.tenant_profile to authenticated;
commit;
