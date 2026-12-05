-- F5.8 (spec control-plane-contas-e-acesso, repositório platform): a empresa da oficina passa a ser um TITULAR do control plane.
-- Passo 1 de 2 (expansão): a escolha do titular. CNPJ e razão social continuam nas colunas antigas até o backfill
-- (apps/api/scripts/backfill-fiscal-party.mjs) preencher "partyId"; o passo 2 (20261205100100_fiscal_party_contract) as retira.
--
-- Rollback: ALTER TABLE "tenant_fiscal_settings" DROP COLUMN "partyId";
ALTER TABLE "tenant_fiscal_settings" ADD COLUMN "partyId" UUID;
