-- F5.8, passo 2 de 2 (contração): CNPJ e razão social saem do Fixer; vêm do titular no control plane.
--
-- GUARDA: PARA se alguma oficina tem CNPJ e ainda não tem titular escolhido (o backfill não rodou ou não resolveu todas). Nada é apagado nesse caso.
-- Ordem no deploy:
--   1. `prisma migrate deploy` aplica o passo 1 e para aqui (se houver dado a migrar);
--   2. `node apps/api/scripts/backfill-fiscal-party.mjs` (simulação) e depois com `--apply`; resolva o que ele listar como pendente;
--   3. `prisma migrate resolve --rolled-back 20261205100100_fiscal_party_contract` e `prisma migrate deploy` de novo.
--
-- Rollback: restaurar as colunas do backup do banco anterior ao passo 2 (o dado de origem agora é o titular no control plane:
--   ALTER TABLE "tenant_fiscal_settings" ADD COLUMN "cnpj" TEXT, ADD COLUMN "legalName" TEXT; e repor pelo backup).
DO $$
DECLARE pending INTEGER;
BEGIN
  SELECT count(*) INTO pending FROM "tenant_fiscal_settings" WHERE "cnpj" IS NOT NULL AND "partyId" IS NULL;
  IF pending > 0 THEN
    RAISE EXCEPTION 'fiscal_party_contract: % oficina(s) com CNPJ sem titular escolhido; rode apps/api/scripts/backfill-fiscal-party.mjs --apply antes', pending;
  END IF;
END $$;

ALTER TABLE "tenant_fiscal_settings" DROP COLUMN "cnpj", DROP COLUMN "legalName";
