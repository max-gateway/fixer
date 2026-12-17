import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createAccessApi, type Transport } from './api';
import { AccessWorkspace } from './components/access-workspace';
import { AccessApiContext } from './hooks';
import { countByStatus, coverage, diff, effective, filterMembers, sameSet } from './model';
import type { AccessInitial, Catalog, Member, Role } from './types';

const catalog: Catalog = {
  groups: [
    {
      key: 'access',
      label: 'Acessos',
      description: 'Pessoas e papéis',
      permissions: [
        { key: 'access.read', label: 'Ver acessos', risk: null },
        { key: 'access.manage', label: 'Gerenciar acessos', risk: 'high' },
      ],
    },
    { key: 'payables', label: 'Contas a pagar', description: 'Parcelas', permissions: [{ key: 'payables.read', label: 'Ver contas', risk: null }] },
  ],
};

const roles: Role[] = [
  { id: 'admin', key: 'fixer_admin', name: 'Admin', description: 'Acesso total', isSystem: true, deprecated: false, permissions: ['access.manage', 'access.read', 'payables.read'], memberCount: 1 },
  { id: 'balcao', key: 'custom-balcao', name: 'Balcão', description: null, isSystem: false, deprecated: false, permissions: ['payables.read'], memberCount: 1 },
];

const member = (o: Partial<Member>): Member => ({
  userId: 'u',
  name: 'Ana Souza',
  email: 'ana@oficina.com',
  accountRole: 'member',
  status: 'active',
  roleIds: [],
  rolesSource: 'explicit',
  isSelf: false,
  isManager: false,
  ...o,
});

const members: Member[] = [
  member({ userId: 'a', name: 'Ana Souza', accountRole: 'owner', roleIds: ['admin'], rolesSource: 'default', isSelf: true, isManager: true }),
  member({ userId: 'b', name: 'João Mecânico', email: 'joao@oficina.com', roleIds: ['balcao'], status: 'invited' }),
  member({ userId: 'c', name: 'Carla', email: 'carla@x.com', status: 'unlinked', rolesSource: 'default' }),
];

describe('model', () => {
  it('filtra por texto sem acento, situação e papel', () => {
    expect(filterMembers(members, { q: 'joao', status: 'all', roleId: 'all' }).map((m) => m.userId)).toEqual(['b']);
    expect(filterMembers(members, { q: '', status: 'unlinked', roleId: 'all' }).map((m) => m.userId)).toEqual(['c']);
    expect(filterMembers(members, { q: '', status: 'all', roleId: 'admin' }).map((m) => m.userId)).toEqual(['a']);
    expect(countByStatus(members)).toMatchObject({ all: 3, active: 1, invited: 1, unlinked: 1 });
  });

  it('diff, sameSet e permissões efetivas', () => {
    expect(diff(['a', 'b'], ['b', 'c'])).toEqual({ added: ['c'], removed: ['a'] });
    expect(sameSet(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameSet(['a'], ['a', 'b'])).toBe(false);
    expect([...effective(['admin', 'balcao'], roles)].sort()).toEqual(['access.manage', 'access.read', 'payables.read']);
  });

  it('cobertura do grupo vira o estado do "marcar todas"', () => {
    expect(coverage(catalog.groups[0]!, new Set(['access.read']))).toEqual({ on: 1, total: 2, state: 'indeterminate' });
    expect(coverage(catalog.groups[0]!, new Set()).state).toBe(false);
    expect(coverage(catalog.groups[1]!, new Set(['payables.read'])).state).toBe(true);
  });

});

describe('api', () => {
  it('monta caminhos e corpos pelo transporte injetado', async () => {
    const t: Transport = { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() } as never;
    const api = createAccessApi(t);
    await api.setRoles('a/b', ['r1']);
    await api.resetRoles('a/b');
    await api.deleteRole('r 1');
    expect(t.put).toHaveBeenCalledWith('/access/members/a%2Fb/roles', { roleIds: ['r1'] }, expect.any(String));
    expect(t.del).toHaveBeenCalledWith('/access/members/a%2Fb/roles', expect.any(String));
    expect(t.del).toHaveBeenCalledWith('/access/roles/r%201', expect.any(String));
  });
});

describe('AccessWorkspace', () => {
  const render = (initial: AccessInitial) => {
    const qc = new QueryClient();
    const api = createAccessApi({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() } as never);
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <AccessApiContext.Provider value={api}>
          <AccessWorkspace initial={initial} />
        </AccessApiContext.Provider>
      </QueryClientProvider>,
    );
  };
  const initial = (permissions: string[]): AccessInitial => ({
    me: { userId: 'u', permissions },
    catalog,
    roles,
    members: { members, seats: { max: 5, used: 2 } },
  });

  it('administrador vê o botão de convite, o medidor do plano e as pessoas com situação e papéis', () => {
    const html = render(initial(['access.read', 'access.manage']));
    expect(html).toContain('Convidar pessoa');
    expect(html).toContain('Usuários do plano');
    expect(html).toContain('2/5');
    expect(html).toContain('João Mecânico');
    expect(html).toContain('Convidado');
    expect(html).toContain('Sem acesso');
    expect(html).toContain('Balcão');
    expect(html).toContain('Dono'); // papel na conta
    expect(html).not.toContain('Histórico'); // a trilha é do control plane
  });

  it('quem só lê não vê o convite', () => {
    expect(render(initial(['access.read']))).not.toContain('Convidar pessoa');
  });
});
