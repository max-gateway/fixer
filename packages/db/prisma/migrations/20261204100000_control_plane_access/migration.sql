-- Fixer direto ao modelo de contas e acesso do control plane (platform docs/specs/control-plane-contas-e-acesso.md, F5.8).
-- O Fixer está só em desenvolvimento, sem consumo real: a troca é direta, sem convivência. NÃO aplicar em ambiente com dados sem pedido do dono.
--
-- 1. Papéis e permissões locais saem: o acesso é calculado pelo control plane (papéis próprios da conta no namespace `fixer`, padrões do manifesto) e chega
--    pelo diretório /v2 e pelo evento identity.member_access.v1. A trilha de acesso é a do control plane.
-- 2. OrgMembership passa a guardar o acesso calculado (papel da conta, permissões por namespace) com a versão do evento; quem sai fica `disabled` com a
--    versão (um evento atrasado não o traz de volta). As linhas antigas não têm o que o modelo novo pede e são recriadas pelo sync do diretório (no boot).
-- 3. OrgProfile recebe a conta como o /v2 a descreve; as linhas antigas também voltam pelo sync.
-- 4. OrgLicense guarda só o que o snapshot assinado entrega (modo, versão, capacidades); prazo e status são do control plane.
-- 5. User deixa de ter `active`: quem não tem acesso no control plane não entra (a linha fica como registro de domínio).
--
-- ROLLBACK: restaurar o backup do banco feito antes da migração (os papéis locais não têm como ser recriados a partir do control plane) e a imagem anterior.

DROP TABLE IF EXISTS "UserRole", "RolePermission", "Role", "Permission", "AccessAuditLog" CASCADE;

ALTER TABLE "User" DROP COLUMN IF EXISTS "active";

DELETE FROM "OrgMembership";
ALTER TABLE "OrgMembership"
  DROP COLUMN "role",
  DROP COLUMN "source",
  ADD COLUMN "userId" UUID NOT NULL,
  ADD COLUMN "accountRole" TEXT NOT NULL,
  ADD COLUMN "access" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "OrgMembership_status_check" CHECK ("status" IN ('active', 'disabled')),
  ADD CONSTRAINT "OrgMembership_accountRole_check" CHECK ("accountRole" IN ('owner', 'admin', 'member', 'billing')),
  ADD CONSTRAINT "OrgMembership_version_check" CHECK ("version" >= 0);

DELETE FROM "OrgProfile";
ALTER TABLE "OrgProfile"
  DROP COLUMN IF EXISTS "ownerEmail",
  ALTER COLUMN "slug" SET NOT NULL,
  ALTER COLUMN "name" SET NOT NULL,
  ADD COLUMN "status" TEXT NOT NULL,
  ADD COLUMN "billingPartyId" UUID NOT NULL,
  ADD CONSTRAINT "OrgProfile_status_check" CHECK ("status" IN ('active', 'suspended', 'closed'));

ALTER TABLE "OrgLicense"
  DROP COLUMN "status",
  DROP COLUMN "trialEndsAt",
  DROP COLUMN "readonlyUntil";
