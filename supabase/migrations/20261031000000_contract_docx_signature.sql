-- Contrato enviado à Autentique pode ser o DOCX do modelo da locadora (preenchido), não só o PDF gerado pelo sistema.
-- A Autentique converte o DOCX em PDF; o PDF assinado continua voltando para o mesmo bucket. Idempotente.
update storage.buckets
   set allowed_mime_types = array[
     'application/pdf',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
   ]
 where id = 'contratos';
