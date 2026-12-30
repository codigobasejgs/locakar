# Migrações desta entrega

Vinte e um arquivos novos, aplicados na ordem do nome. **Nenhum foi aplicado em produção.** Nenhuma migração já publicada foi editada.

## O que vale para todas

- **Dependência:** cada arquivo supõe os anteriores da lista e o esquema publicado até `3439ac4`.
- **Versão publicada sobre o banco novo:** funciona. Provado por `scripts/e2e/previous-version.cjs` (telas e gravações) e `scripts/e2e/previous-rollback.cjs` (ida, volta e nova ida no mesmo banco, com uma locadora ligada e outra desligada).
- **Repetir e desfazer:** `scripts/sql/migrations.cjs` aplica a lista sobre um banco em uso, aplica de novo, executa nove instruções de voltar atrás e aplica outra vez. Nenhuma linha antiga muda de valor; só a data de atualização dos planos é tocada.
- **Voltar atrás:** a regra é publicar a versão anterior do site e **manter** as migrações. Desfazer no banco só se a própria migração causar problema, com a instrução da coluna "Desfazer".
- **Sem linha em `org_modules`, o recurso está desligado.** Nada muda para as locadoras existentes, salvo onde a tabela diz "todas".

## Lista

| Arquivo | Para quê | Preenche dados existentes? | Vale para | Desfazer |
|---|---|---|---|---|
| `20261228090000_fleet_ops` | Prazo contratual da multa, tipo e previsão da manutenção, categoria e anexo da despesa, principal condutor | Manutenções antigas recebem o tipo "outros" | todas | Colunas opcionais: a versão anterior ignora |
| `20261228100000_subscription_terms` | Preço que a locadora aceitou, em versões que não mudam | **Sim.** Marca a garantia dos planos, deriva a oferta de cadastro e cria a condição de quem já pagou, a partir das faturas pagas. Caso sem prova fica "em revisão" | todas | Só com cópia: as condições derivadas podem ser apagadas, as aceitas depois não |
| `20261228110000_alnum_cnpj` | CNPJ com letras comparado sem perder as letras | Não | todas | Reaplicar `sign_contract` de `20261013000100` e apagar o índice |
| `20261228120000_finance_links` | Ligar a nota à manutenção, para não contar o custo duas vezes | Não | todas | Apagar as duas colunas |
| `20261228130000_jobs` | Fila dos avisos automáticos | Não | todas | Rodar `prepare_rollback(true)` e publicar a versão anterior |
| `20261228140000_modules_core` | Recursos liberados, unidades, centros de custo, posse e ocupação por horário | Não. A regra de reserva por dia inteiro é recriada igual para quem não usa horário | recurso ligado | Desligar os recursos |
| `20261228150000_sales_operation` | Importação, cotação, troca, extensão e caução | Não | recurso ligado | Desligar |
| `20261228160000_operation_results` | Conciliação, Pix Automático, tarefas, oficina, vistoria comparada e margem | Não | recurso ligado | Desligar |
| `20261228170000_legal_cases` | Casos, contestações, privacidade e preservação | Não | recurso ligado | Desligar. Preservações continuam valendo |
| `20261228180000_contract_review_fines` | Cláusulas, aditivos, assinatura externa e multas com protocolo | Não | recurso ligado | Desligar |
| `20261228190000_expansion` | Rastreador, proprietários, fechamento, economia da plataforma e fontes públicas | Não. Toda locadora começa como conta normal, não interna | recurso ligado e Super Admin | Desligar |
| `20261229100000_price_guard` | Impede cobrança acima do contratado, mesmo com o site anterior | Não | todas | `drop trigger platform_invoice_price_guard` e `drop function prepare_rollback` |
| `20261229110000_rollback_tools` | Encerra a fila antes de voltar de versão, sem repetir aviso | Não | só o servidor | Apagar a função |
| `20261229120000_schedule_off_guard` | Reserva por hora continua ocupando a vaga com a agenda desligada | Não | quem já usou horário | Apagar o gatilho e a função |
| `20261229130000_tenant_profile_active_org` | Cliente de duas locadoras vê o cadastro da locadora aberta | Não | todas | Recriar a visão com `c.user_id = (select auth.uid())` |
| `20261229140000_km_from_moves` | Quilometragem de troca, transferência e locação chega ao cadastro | Não | recurso ligado | Apagar três gatilhos e três funções |
| `20261229150000_deposit_ref_conflict` | Comprovante de caução repetido com outro valor é recusado | Não | recurso ligado | Reaplicar `deposit_move` de `20261228150000` |
| `20261229160000_return_unit` | Carro devolvido passa para a loja que recebeu | Não | recurso ligado | Apagar o gatilho e a função |
| `20261229170000_late_return_busy` | Carro atrasado aparece ocupado | Não | recurso ligado | Reaplicar `vehicle_occupancy` de `20261228140000` |
| `20261229180000_reservation_template` | Coluna que a tela de reservas grava e nunca existiu em migração | Não | todas | Não precisa |
| `20261230100000_rental_request_annual` | Pedido de plano anual, que o aplicativo oferece e o banco publicado recusava | Não | todas | Não precisa |

As instruções testadas são as de `20261228120000` e dos oito primeiros arquivos de 29/12. Para os recursos desligados não há o que desfazer no banco: basta desligar.

## Antes de aplicar em produção

1. Cópia do banco e dos arquivos, com hora anotada e restauração conhecida.
2. Conferir se a coluna `reservations.contract_template_id` já existe (pode ter sido criada à mão). A migração aceita os dois casos.
3. Contar as assinaturas e as faturas pagas. Depois de aplicar, comparar com **Preço contratado** no Super Admin.
4. Conferir em **Preço contratado** quem ficou "em revisão". Essas locadoras não recebem cobrança maior nem suspensão até a decisão.

Consulta de conferência, só leitura:

```sql
select o.status, (t.organization_id is not null) as tem_condicao, count(*) from organizations o left join subscription_terms t on t.organization_id = o.id and t.status = 'active' group by 1, 2;
select source, kind, count(*) from subscription_terms where status = 'active' group by 1, 2;
select * from prepare_rollback(); -- sem "true" só mostra o que faria
```

## O que o ensaio não cobre

Volume e particularidades do banco real: colunas criadas à mão, dados fora do padrão e tempo de bloqueio. Por isso o primeiro passo da publicação é um ambiente de teste com cópia do esquema.
