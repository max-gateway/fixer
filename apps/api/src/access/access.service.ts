import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.decorators.js';
import { ACCESS_MANAGE, FIXER_NAMESPACE, PERMISSION_GROUPS, PERMISSIONS } from '../auth/permissions.catalog.js';
import { PlanLimits } from '../control-plane/plan-limits.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import type { CreateRoleInput, InviteInput, UpdateRoleInput } from './access.schemas.js';
import { ControlPlaneAccessClient, type CpMember, type CpMemberAccess, type CpRole } from './control-plane-access.client.js';

export type MemberStatus = 'active' | 'invited' | 'unlinked' | 'inactive';

export interface MemberView {
  /** Id da pessoa no control plane: identifica a pessoa nas rotas. */
  userId: string;
  name: string;
  email: string;
  /** Papel na CONTA (owner, admin, member, billing). */
  accountRole: string;
  status: MemberStatus;
  /** Papéis do Fixer que valem para a pessoa (atribuídos ou, sem atribuição, o padrão do papel da conta). */
  roleIds: string[];
  /** `default`: a pessoa segue o padrão do papel da conta; `explicit`: tem atribuição própria no Fixer. */
  rolesSource: 'default' | 'explicit';
  isSelf: boolean;
  isManager: boolean;
}

export interface RoleView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  /** Papel de sistema (do manifesto do Fixer): não se edita nem se apaga. */
  isSystem: boolean;
  deprecated: boolean;
  permissions: string[];
  memberCount: number;
}

/** Chave do papel próprio a partir do nome (o control plane exige uma chave estável por namespace). */
export function roleKeyFrom(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `custom-${base || 'papel'}`;
}

/** Até `n` leituras ao mesmo tempo (a tela lê o acesso de cada pessoa). */
async function mapLimit<T, R>(xs: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = Array.from({ length: xs.length });
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, xs.length) }, async () => {
      while (i < xs.length) {
        const k = i++;
        out[k] = await fn(xs[k]!);
      }
    }),
  );
  return out;
}

/**
 * Tela Acessos do Fixer como CLIENTE do control plane: pessoas da conta, papéis do namespace `fixer` (os de sistema do manifesto e os próprios da conta),
 * atribuições e convites. Toda regra (dono não sai, papel de sistema não muda, permissão descontinuada, escopo) é do control plane: o erro dele passa à tela.
 * O Fixer só confere a cota `fixer.users` antes de dar acesso a mais alguém, porque a capacidade é dele. A trilha das mudanças fica no control plane.
 */
@Injectable()
export class AccessService {
  constructor(
    private readonly cp: ControlPlaneAccessClient,
    private readonly prisma: PrismaService,
    private readonly limits: PlanLimits,
  ) {}

  // ---------------------------------------------------------------- leitura

  /** Permissões do usuário logado NESTA conta (a web usa para mostrar ou esconder ações). */
  me(user: AuthUser) {
    return { userId: user.id, permissions: [...user.permissions].sort() };
  }

  catalog() {
    return {
      groups: PERMISSION_GROUPS.map((g) => ({ ...g, permissions: PERMISSIONS.filter((p) => p.group === g.key).map(({ key, label, risk }) => ({ key, label, risk: risk ?? null })) })),
    };
  }

  async roles(): Promise<RoleView[]> {
    const orgId = TenantContext.require();
    const [{ roles }, members] = await Promise.all([this.cp.listRoles(orgId, FIXER_NAMESPACE), this.activeAccess(orgId)]);
    return this.roleViews(roles, members.map((m) => m.access));
  }

  /** Pessoas da conta, com o papel da conta e os papéis do Fixer de cada uma, e os assentos da cota `fixer.users`. */
  async members(actor: AuthUser): Promise<{ members: MemberView[]; seats: { max: number | null; used: number } }> {
    const orgId = TenantContext.require();
    const [list, seats] = await Promise.all([this.activeAccess(orgId), this.limits.userSeats()]);
    const self = await this.prisma.orgMembership.findFirst({ where: { orgId, keycloakId: actor.keycloakId }, select: { userId: true } });
    const members = list
      .map(({ member, access }) => this.memberView(member, access, self?.userId ?? null))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return { members, seats };
  }

  // ---------------------------------------------------------------- pessoas

  /** Convida a pessoa (papel `member` na conta) e atribui os papéis do Fixer escolhidos. Confere a cota antes. */
  async invite(input: InviteInput) {
    const orgId = TenantContext.require();
    await this.limits.assertActiveUserSlot();
    const added = await this.cp.addMember(orgId, { email: input.email, name: input.name?.trim() || input.email.split('@')[0]!, role: 'member' });
    for (const roleId of input.roleIds) await this.cp.putAssignment(orgId, added.userId, roleId);
    return { userId: added.userId, identity: added.identity };
  }

  /**
   * Troca os papéis do Fixer da pessoa pelo conjunto pedido (atribuição explícita: o padrão do papel da conta deixa de valer). Lista vazia = sem acesso ao Fixer.
   * Para voltar ao padrão, `resetRoles`.
   */
  async setRoles(userId: string, roleIds: readonly string[]) {
    const orgId = TenantContext.require();
    const current = fixerAccess(await this.cp.memberAccess(orgId, userId));
    const had = new Set(current?.source === 'explicit' ? current.roles.map((r) => r.roleId) : []);
    const want = new Set(roleIds);
    if (want.size > 0 && (current?.roles.length ?? 0) === 0) await this.limits.assertActiveUserSlot(); // ganhar acesso ocupa assento
    for (const roleId of want) if (!had.has(roleId)) await this.cp.putAssignment(orgId, userId, roleId);
    for (const roleId of had) if (!want.has(roleId)) await this.cp.deleteAssignment(orgId, userId, roleId);
    return { userId };
  }

  /** Volta a pessoa ao padrão do papel da conta no Fixer (o que o manifesto ou a conta definiram). */
  async resetRoles(userId: string) {
    await this.cp.resetNamespace(TenantContext.require(), userId, FIXER_NAMESPACE);
    return { userId };
  }

  async deactivate(userId: string) {
    return this.cp.removeMember(TenantContext.require(), userId);
  }

  /** Reativar é convidar de novo a mesma pessoa (o control plane reaproveita a conta e o vínculo). Ocupa assento. */
  async reactivate(userId: string) {
    const orgId = TenantContext.require();
    const m = (await this.cp.listMembers(orgId)).members.find((x) => x.userId === userId);
    if (!m) throw new HttpException({ statusCode: 404, error: 'member_not_found', message: 'Pessoa inexistente nesta conta' }, HttpStatus.NOT_FOUND);
    if (m.status === 'active') return { userId, changed: false };
    await this.limits.assertActiveUserSlot();
    await this.cp.addMember(orgId, { email: m.email, name: m.name, role: m.role === 'owner' ? 'admin' : (m.role as 'admin' | 'member' | 'billing') });
    return { userId, changed: true };
  }

  // ---------------------------------------------------------------- papéis

  async createRole(input: CreateRoleInput) {
    const orgId = TenantContext.require();
    const r = await this.cp.createRole(orgId, {
      namespace: FIXER_NAMESPACE,
      key: roleKeyFrom(input.name),
      name: input.name.trim(),
      ...(input.description ? { description: input.description } : {}),
      permissions: input.permissions,
    });
    return { id: r.id };
  }

  async updateRole(id: string, input: UpdateRoleInput) {
    const orgId = TenantContext.require();
    const cur = (await this.cp.listRoles(orgId, FIXER_NAMESPACE)).roles.find((r) => r.id === id);
    if (!cur) throw new HttpException({ statusCode: 404, error: 'role_not_found', message: 'Papel inexistente' }, HttpStatus.NOT_FOUND);
    if (!cur.custom) throw new HttpException({ statusCode: 409, error: 'system_role', message: 'Papel de sistema não se edita: crie um papel próprio' }, HttpStatus.CONFLICT);
    const description = input.description === undefined ? cur.description : (input.description ?? '');
    const r = await this.cp.updateRole(orgId, id, {
      name: input.name?.trim() ?? cur.name,
      ...(description ? { description } : {}),
      permissions: input.permissions ?? cur.permissions,
    });
    return { id: r.id };
  }

  async deleteRole(id: string) {
    const orgId = TenantContext.require();
    const affected = (await this.activeAccess(orgId)).filter((m) => m.access && fixerAccess(m.access)?.roles.some((r) => r.roleId === id)).length;
    await this.cp.deleteRole(orgId, id);
    return { affectedMembers: affected };
  }

  // ---------------------------------------------------------------- apoio

  /** Membros da conta com o acesso de cada um (os desativados vêm sem acesso). */
  private async activeAccess(orgId: string): Promise<{ member: CpMember; access: CpMemberAccess | null }[]> {
    const { members } = await this.cp.listMembers(orgId);
    return mapLimit(members, 4, async (member) => ({ member, access: member.status === 'active' ? await this.cp.memberAccess(orgId, member.userId) : null }));
  }

  private memberView(m: CpMember, access: CpMemberAccess | null, selfId: string | null): MemberView {
    const fx = access ? fixerAccess(access) : undefined;
    const permissions = new Set(fx?.grants.flatMap((g) => g.permissions) ?? []);
    const status: MemberStatus = m.status !== 'active' ? 'inactive' : !m.hasLogin ? 'invited' : permissions.size === 0 ? 'unlinked' : 'active';
    return {
      userId: m.userId,
      name: m.name,
      email: m.email,
      accountRole: m.role,
      status,
      roleIds: fx?.roles.map((r) => r.roleId) ?? [],
      rolesSource: fx?.source ?? 'default',
      isSelf: m.userId === selfId,
      isManager: permissions.has(ACCESS_MANAGE),
    };
  }

  private roleViews(roles: CpRole[], access: (CpMemberAccess | null)[]): RoleView[] {
    const count = new Map<string, number>();
    for (const a of access) for (const r of (a && fixerAccess(a)?.roles) || []) count.set(r.roleId, (count.get(r.roleId) ?? 0) + 1);
    return roles
      .map((r) => ({
        id: r.id,
        key: r.key,
        name: r.name,
        description: r.description || null,
        isSystem: !r.custom,
        deprecated: r.status === 'deprecated',
        permissions: [...r.permissions].sort(),
        memberCount: count.get(r.id) ?? 0,
      }))
      .sort((a, b) => Number(b.isSystem) - Number(a.isSystem) || a.name.localeCompare(b.name, 'pt-BR'));
  }
}

const fixerAccess = (a: CpMemberAccess) => a.namespaces.find((n) => n.namespace === FIXER_NAMESPACE);
