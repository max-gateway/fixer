import type { DirectoryMember, DirectoryOrg, DirectoryStore } from '@max-gateway/directory-sync';
import { Prisma } from '@fixer/db';
import type { SystemPrismaService } from '../prisma/system-prisma.service.js';

/** Estado de acesso de um membro como o control plane o publica (diretório `/v2` ou `identity.member_access.v1`). */
export interface MemberAccessState {
  orgId: string;
  keycloakSub: string;
  userId: string;
  /** `null` no evento (sem dado pessoal): mantém o e-mail já gravado. */
  email: string | null;
  accountRole: string;
  access: DirectoryMember['access'];
  version: number;
}

/**
 * Projeção local do diretório do control plane (`OrgProfile` e `OrgMembership`), alimentada pelo `@max-gateway/directory-sync` (reconciliação) e pelo
 * evento `identity.member_access.v1` (caminho rápido). Os dois trazem a MESMA versão por membro: o estado só é gravado se a versão não regride, então a
 * leitura do diretório feita antes de uma revogação não devolve a permissão revogada. Atravessa organizações, então usa o cliente de sistema (sem RLS).
 */
export class FixerDirectoryStore implements DirectoryStore {
  constructor(
    private readonly system: Pick<SystemPrismaService, 'orgProfile' | 'orgMembership' | '$executeRaw'>,
    /** Reconciliação da licença: o diretório traz o modo da conta; se a licença gravada diverge (evento perdido), ela é buscada de novo. */
    private readonly licence?: { reconcile(orgId: string, mode: DirectoryOrg['mode']): Promise<void> },
  ) {}

  async upsertOrg(org: DirectoryOrg): Promise<void> {
    const data = { slug: org.slug, name: org.name, status: org.status, billingPartyId: org.billingPartyId };
    await this.system.orgProfile.upsert({ where: { orgId: org.orgId }, update: data, create: { orgId: org.orgId, ...data } });
    await this.licence?.reconcile(org.orgId, org.mode);
  }

  upsertMember(m: DirectoryMember): Promise<void> {
    return this.applyAccess({ orgId: m.orgId, keycloakSub: m.keycloakSub, userId: m.userId, email: m.email, accountRole: m.accountRole, access: m.access, version: m.version });
  }

  /**
   * Grava o estado ATIVO do membro se a versão não regride (idempotente: o mesmo estado pode chegar pelo evento e pelo diretório). Quem está `disabled` só
   * volta com versão MAIOR: o estado de antes da saída, chegando atrasado, não o reativa.
   */
  async applyAccess(s: MemberAccessState): Promise<void> {
    const access = JSON.stringify(s.access);
    const email = s.email?.toLowerCase() ?? '';
    await this.system.$executeRaw(Prisma.sql`
      INSERT INTO "OrgMembership" ("orgId", "keycloakId", "userId", "email", "accountRole", "access", "status", "version", "updatedAt")
      VALUES (${s.orgId}::uuid, ${s.keycloakSub}, ${s.userId}::uuid, ${email}, ${s.accountRole}, ${access}::jsonb, 'active', ${s.version}, now())
      ON CONFLICT ("orgId", "keycloakId") DO UPDATE SET
        "userId" = EXCLUDED."userId",
        "email" = CASE WHEN EXCLUDED."email" = '' THEN "OrgMembership"."email" ELSE EXCLUDED."email" END,
        "accountRole" = EXCLUDED."accountRole",
        "access" = EXCLUDED."access",
        "status" = 'active',
        "version" = EXCLUDED."version",
        "updatedAt" = now()
      WHERE ("OrgMembership"."status" = 'active' AND "OrgMembership"."version" <= EXCLUDED."version")
         OR ("OrgMembership"."status" = 'disabled' AND "OrgMembership"."version" < EXCLUDED."version")`);
  }

  /** Membro desativado (evento com `status: disabled`, versão `version`): fica marcado com o acesso vazio, a menos que já haja estado mais novo. */
  async removeMember(orgId: string, keycloakSub: string, version: number): Promise<void> {
    await this.system.orgMembership.updateMany({
      where: { orgId, keycloakId: keycloakSub, version: { lte: version } },
      data: { status: 'disabled', access: [], version },
    });
  }

  async memberSubsOf(orgId: string): Promise<string[]> {
    const rows = await this.system.orgMembership.findMany({ where: { orgId, status: 'active' }, select: { keycloakId: true } });
    return rows.map((r) => r.keycloakId);
  }

  /** Quem o diretório deixou de listar: fica `disabled` com a versão que tinha (só volta com versão maior). */
  async removeMembers(orgId: string, subs: string[]): Promise<number> {
    if (subs.length === 0) return 0;
    const r = await this.system.orgMembership.updateMany({ where: { orgId, status: 'active', keycloakId: { in: subs } }, data: { status: 'disabled', access: [] } });
    return r.count;
  }

  async orgIds(): Promise<string[]> {
    const rows = await this.system.orgProfile.findMany({ select: { orgId: true } });
    return rows.map((r) => r.orgId);
  }

  async countMembers(): Promise<number> {
    return this.system.orgMembership.count({ where: { status: 'active' } });
  }
}
