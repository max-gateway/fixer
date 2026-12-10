import { describe, expect, it, vi } from 'vitest';
import { FixerTenantDirectory } from './fixer-tenant-directory.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const access = (permissions: string[]) => [{ namespace: 'fixer', grants: [{ stores: '*', permissions }] }];

function build(opts: { members?: { orgId: string; accountRole: string; access: unknown }[]; licences?: { orgId: string; mode: string }[] } = {}) {
  const members = vi.fn(async () => opts.members ?? []);
  const licences = vi.fn(async () => opts.licences ?? []);
  const directory = new FixerTenantDirectory({ orgMembership: { findMany: members }, orgLicense: { findMany: licences } } as never, { catalogs: ['rocket-autopecas'] } as never);
  return { directory, members, licences };
}

describe('FixerTenantDirectory.accessOf (acesso calculado pelo control plane)', () => {
  it('sem vínculo: vazio, e nem consulta licença', async () => {
    const { directory, licences } = build();
    expect(await directory.accessOf('ninguem')).toEqual([]);
    expect(licences).not.toHaveBeenCalled();
  });

  it('só membros ativos, e o modo vem da licença', async () => {
    const { directory, members } = build({
      members: [{ orgId: A, accountRole: 'admin', access: access(['invoices.read']) }, { orgId: B, accountRole: 'member', access: access([]) }],
      licences: [{ orgId: A, mode: 'full' }, { orgId: B, mode: 'readonly' }],
    });
    expect(await directory.accessOf('u1')).toEqual([
      { orgId: A, mode: 'full', accountRole: 'admin', access: access(['invoices.read']) },
      { orgId: B, mode: 'readonly', accountRole: 'member', access: access([]) },
    ]);
    expect(members).toHaveBeenCalledWith(expect.objectContaining({ where: { keycloakId: 'u1', status: 'active' } }));
  });

  it('conta sem licença ou com modo none não aparece (fecha)', async () => {
    const { directory } = build({
      members: [{ orgId: A, accountRole: 'owner', access: access(['access.manage']) }, { orgId: B, accountRole: 'owner', access: access(['access.manage']) }],
      licences: [{ orgId: B, mode: 'none' }],
    });
    expect(await directory.accessOf('u1')).toEqual([]);
  });

  it('aceita os namespaces do próprio manifesto, sem permissão por loja', () => {
    const { directory } = build();
    const fixer = directory.acceptedNamespaces().fixer!;
    expect(fixer.permissions.find((p) => p.key === 'invoices.read')).toEqual({ key: 'invoices.read', effect: 'read', storeScoped: false });
    expect(fixer.permissions.find((p) => p.key === 'fiscal.manage')?.effect).toBe('write');
  });

  it('loja implícita = a organização; catálogos da configuração', async () => {
    const { directory } = build();
    expect(await directory.storesOf(A.toUpperCase())).toEqual([A]);
    expect(await directory.catalogsOf(A)).toEqual(['rocket-autopecas']);
  });
});
