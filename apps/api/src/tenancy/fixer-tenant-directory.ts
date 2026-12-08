import type { AcceptedNamespace, MemberAccess, TenantDirectory } from '@max-gateway/auth';
import { Injectable } from '@nestjs/common';
import { PlatformCatalogConfig } from '../catalog-platform/platform-catalog.config.js';
import { SystemPrismaService } from '../prisma/system-prisma.service.js';
import { acceptedNamespaces } from './fixer-access.js';

type Access = MemberAccess['access'];

/**
 * Registro de tenants do Fixer para o `@max-gateway/auth` (porta `TenantDirectory`, modelo de acesso `accessOf`): em que contas a pessoa entra, com que modo
 * e com que permissões. Tudo já chega CALCULADO pelo control plane (projeção local em `OrgMembership` e `OrgLicense`); o Fixer não traduz papel. O modo
 * é o da licença assinada; conta sem licença (`none`) não aparece. Leitura local: o login não depende do control plane no ar.
 *
 * Atravessa organizações, então usa o cliente de sistema (sem RLS), lendo só as contas da própria pessoa. Sem cache: a revogação vale na próxima requisição.
 */
@Injectable()
export class FixerTenantDirectory implements TenantDirectory {
  private readonly accepts: Readonly<Record<string, AcceptedNamespace>> = acceptedNamespaces();

  constructor(
    private readonly system: SystemPrismaService,
    private readonly config: PlatformCatalogConfig,
  ) {}

  /** Namespaces aceitos (para o `resolvePrincipal`). */
  acceptedNamespaces(): Readonly<Record<string, AcceptedNamespace>> {
    return this.accepts;
  }

  async accessOf(userSub: string): Promise<MemberAccess[]> {
    const rows = await this.system.orgMembership.findMany({ where: { keycloakId: userSub, status: 'active' }, select: { orgId: true, accountRole: true, access: true } });
    if (rows.length === 0) return [];
    const licenses = await this.system.orgLicense.findMany({ where: { orgId: { in: rows.map((r) => r.orgId) } }, select: { orgId: true, mode: true } });
    const modeOf = new Map(licenses.map((l) => [l.orgId, l.mode]));
    const out: MemberAccess[] = [];
    for (const r of rows) {
      const mode = modeOf.get(r.orgId);
      if (mode !== 'full' && mode !== 'readonly') continue; // sem licença ou `none`: sem acesso
      out.push({ orgId: r.orgId.toLowerCase(), mode, accountRole: r.accountRole, access: r.access as unknown as Access });
    }
    return out;
  }

  /** O Fixer não tem o conceito de loja: cada organização tem uma loja implícita, com o próprio id da organização. */
  async storesOf(orgId: string): Promise<string[]> {
    return [orgId.toLowerCase()];
  }

  async catalogsOf(_orgId: string): Promise<string[]> {
    return [...this.config.catalogs];
  }
}
