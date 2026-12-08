// Backfill da F5.8 (spec control-plane-contas-e-acesso, repositório platform): cada oficina com CNPJ salvo passa a apontar para o TITULAR do control plane
// com esse CNPJ ("tenant_fiscal_settings"."partyId"). Roda entre os dois passos da migração (20261205100000 e 20261205100100); ver o cabeçalho do passo 2.
//
//   node apps/api/scripts/backfill-fiscal-party.mjs            simulação: lista o que faria, não grava nada
//   node apps/api/scripts/backfill-fiscal-party.mjs --apply    grava "partyId" e cadastra no control plane o titular que faltar
//
// Ambiente: SYSTEM_DATABASE_URL (ou DATABASE_URL), papel que atravessa as oficinas; CONTROL_PLANE_URL e CONTROL_PLANE_API_KEY (chave `product` presa ao Fixer).
// Regras: titular EMPRESA da conta com o mesmo CNPJ é reaproveitado; se a conta não tem, é cadastrado com a razão social salva. Sem razão social, ou com o
// CNPJ já titular de OUTRA conta (409 document_in_use), a oficina fica PENDENTE e é listada: o passo 2 da migração para até ela ser resolvida à mão.
// Idempotente: oficina com "partyId" é pulada.
import { ControlPlaneParties } from '@max-gateway/directory-sync';
import { PrismaClient } from '@fixer/db';

const apply = process.argv.includes('--apply');
const { CONTROL_PLANE_URL, CONTROL_PLANE_API_KEY } = process.env;
const dbUrl = process.env.SYSTEM_DATABASE_URL ?? process.env.DATABASE_URL;
if (!CONTROL_PLANE_URL || !CONTROL_PLANE_API_KEY || !dbUrl) {
  console.error('Defina SYSTEM_DATABASE_URL (ou DATABASE_URL), CONTROL_PLANE_URL e CONTROL_PLANE_API_KEY.');
  process.exit(2);
}

const prisma = new PrismaClient({ datasourceUrl: dbUrl });
const parties = new ControlPlaneParties({ baseUrl: CONTROL_PLANE_URL.replace(/\/+$/, ''), apiKey: CONTROL_PLANE_API_KEY, cacheTtlMs: 0 });

const rows = await prisma.$queryRaw`
  SELECT "orgId"::text AS "orgId", "cnpj", "legalName" FROM "tenant_fiscal_settings" WHERE "cnpj" IS NOT NULL AND "partyId" IS NULL ORDER BY "orgId"`;

const out = { reused: 0, created: 0, pending: [] };
for (const r of rows) {
  try {
    const list = await parties.list(r.orgId);
    let party = list.find((p) => p.kind === 'company' && p.document === r.cnpj);
    let action = 'reaproveita';
    if (!party) {
      if (!r.legalName || r.legalName.trim().length < 2) {
        out.pending.push({ orgId: r.orgId, motivo: 'sem razão social salva: cadastre o titular na conta e escolha-o no Fixer' });
        continue;
      }
      action = 'cadastra';
      if (apply) party = await parties.create(r.orgId, { kind: 'company', document: r.cnpj, name: r.legalName.trim() });
    }
    if (apply) await prisma.$executeRaw`UPDATE "tenant_fiscal_settings" SET "partyId" = ${party.id}::uuid WHERE "orgId" = ${r.orgId}::uuid AND "partyId" IS NULL`;
    if (action === 'cadastra') out.created++;
    else out.reused++;
    console.log(`${apply ? '' : '[simulação] '}${r.orgId}: ${action} o titular${party ? ` ${party.id}` : ''}`);
  } catch (err) {
    // 409 document_in_use: o CNPJ é titular de outra conta (o control plane não diz qual). 404: a conta não existe ou não assina o Fixer.
    out.pending.push({ orgId: r.orgId, motivo: `${err.code ?? err.status ?? 'erro'}: ${err.message}` });
  }
}

await prisma.$disconnect();
console.log(JSON.stringify({ apply, total: rows.length, reaproveitados: out.reused, cadastrados: out.created, pendentes: out.pending }, null, 2));
process.exit(out.pending.length ? 1 : 0);
