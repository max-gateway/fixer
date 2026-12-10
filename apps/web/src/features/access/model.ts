// Regras de apresentação da tela de acessos. Puras (sem React): fáceis de testar e de reaproveitar.
import type { Catalog, CatalogGroup, Member, MemberStatus, Role } from './types';

export const STATUS_META: Record<MemberStatus, { label: string; hint: string; dot: string; chip: string }> = {
  active: { label: 'Ativo', hint: 'Já entrou e tem acesso ao Fixer', dot: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-800 ring-emerald-600/15' },
  invited: { label: 'Convidado', hint: 'Ainda não criou o login', dot: 'bg-sky-500', chip: 'bg-sky-50 text-sky-800 ring-sky-600/15' },
  unlinked: { label: 'Sem acesso', hint: 'Está na conta, mas sem papel no Fixer', dot: 'bg-slate-400', chip: 'bg-slate-100 text-slate-600 ring-slate-500/15' },
  inactive: { label: 'Desativado', hint: 'Desativada na conta: não entra nesta oficina', dot: 'bg-amber-500', chip: 'bg-amber-50 text-amber-900 ring-amber-600/20' },
};

export const STATUS_ORDER: MemberStatus[] = ['active', 'invited', 'unlinked', 'inactive'];

/** Matiz estável por nome: cada papel tem sempre a mesma cor em todas as telas. */
export function roleHue(name: string): number {
  let h = 7;
  for (const c of name) h = (h * 33 + c.codePointAt(0)!) % 360;
  return h;
}

export const roleStyle = (role: Pick<Role, 'name' | 'isSystem'>) =>
  role.isSystem
    ? { backgroundColor: 'color-mix(in oklab, var(--brand-primary) 12%, var(--card))', color: 'var(--brand-hover)', borderColor: 'color-mix(in oklab, var(--brand-primary) 30%, var(--card))' }
    : { backgroundColor: `oklch(0.96 0.03 ${roleHue(role.name)})`, color: `oklch(0.38 0.09 ${roleHue(role.name)})`, borderColor: `oklch(0.88 0.05 ${roleHue(role.name)})` };

export type MemberFilter = { q: string; status: MemberStatus | 'all'; roleId: string | 'all' };
export const EMPTY_FILTER: MemberFilter = { q: '', status: 'all', roleId: 'all' };

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

export function filterMembers(members: Member[], f: MemberFilter): Member[] {
  const q = fold(f.q.trim());
  return members.filter(
    (m) =>
      (f.status === 'all' || m.status === f.status) &&
      (f.roleId === 'all' || m.roleIds.includes(f.roleId)) &&
      (!q || fold(m.name).includes(q) || fold(m.email).includes(q)),
  );
}

export function countByStatus(members: Member[]): Record<MemberStatus | 'all', number> {
  const out = { all: members.length, active: 0, invited: 0, unlinked: 0, inactive: 0 };
  for (const m of members) out[m.status]++;
  return out;
}

export function diff(before: readonly string[], after: readonly string[]) {
  const b = new Set(before);
  const a = new Set(after);
  return { added: [...a].filter((x) => !b.has(x)), removed: [...b].filter((x) => !a.has(x)) };
}

export const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && diff(a, b).added.length === 0;

/** Quantas permissões do grupo estão ligadas: decide o estado do "marcar todas" (inclusive o misto). */
export function coverage(group: CatalogGroup, granted: ReadonlySet<string>): { on: number; total: number; state: boolean | 'indeterminate' } {
  const on = group.permissions.filter((p) => granted.has(p.key)).length;
  const total = group.permissions.length;
  return { on, total, state: on === 0 ? false : on === total ? true : 'indeterminate' };
}

export function allPermissionKeys(catalog: Catalog): string[] {
  return catalog.groups.flatMap((g) => g.permissions.map((p) => p.key));
}

export function permissionLabel(catalog: Catalog, key: string): string {
  for (const g of catalog.groups) for (const p of g.permissions) if (p.key === key) return p.label;
  return key;
}

/** Permissões efetivas de uma pessoa (união dos papéis), para a prévia "o que ela vai poder fazer". */
export function effective(roleIds: readonly string[], roles: Role[]): Set<string> {
  const ids = new Set(roleIds);
  return new Set(roles.filter((r) => ids.has(r.id)).flatMap((r) => r.permissions));
}

/** Papel na conta, em português (o papel da conta define o padrão de acesso no Fixer). */
export const ACCOUNT_ROLE_LABEL: Record<string, string> = { owner: 'Dono', admin: 'Administrador', member: 'Membro', billing: 'Financeiro' };

export const ACCESS_MANAGE = 'access.manage';
