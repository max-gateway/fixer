import type { PrismaClient } from '@fixer/db';
import { applySnapshot } from '@max-gateway/directory-sync';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemClient } from '../../test/db.js';
import { OTHER_ORG, TEST_ORG } from '../../test/setup.js';
import type { SystemPrismaService } from '../prisma/system-prisma.service.js';
import { FixerDirectoryStore } from './fixer-directory.store.js';

/**
 * A projeção do diretório `/v2` e do evento `identity.member_access` contra Postgres REAL (cliente de sistema, como a API). Só roda com FISCAL_TEST_DATABASE_URL (banco descartável, já migrado,
 * ver README). Apaga o que cria, nas duas organizações de teste.
 */
const URL = process.env.FISCAL_TEST_DATABASE_URL;
const A = TEST_ORG;
const B = OTHER_ORG;

const P = '99999999-9999-4999-8999-999999999999';
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fx = (permissions: string[]) => [{ namespace: 'fixer', grants: [{ stores: '*' as const, permissions }] }];

describe.skipIf(!URL)('FixerDirectoryStore (Postgres real)', () => {
  let sys: PrismaClient;
  let store: FixerDirectoryStore;
  const reconciled: string[] = [];

  const wipe = async () => {
    await sys.orgMembership.deleteMany({ where: { orgId: { in: [A, B] } } });
    await sys.orgProfile.deleteMany({ where: { orgId: { in: [A, B] } } });
  };
  const members = (orgId: string) =>
    sys.orgMembership.findMany({ where: { orgId }, orderBy: { keycloakId: 'asc' }, select: { keycloakId: true, accountRole: true, status: true, version: true, email: true, access: true } });
  const org = (orgId: string) => ({ orgId, slug: orgId.slice(0, 4), name: `Oficina ${orgId.slice(0, 4)}`, status: 'active' as const, mode: 'full' as const, billingPartyId: P, parties: [], stores: [] });
  const mem = (orgId: string, sub: string, n: number, over: Partial<{ accountRole: string; email: string | null; version: number; permissions: string[] }> = {}) => ({
    orgId, userId: uid(n), keycloakSub: sub, accountRole: over.accountRole ?? 'member', email: over.email === undefined ? `${sub}@X.com` : over.email,
    version: over.version ?? 1, access: fx(over.permissions ?? ['invoices.read']),
  });

  beforeAll(async () => {
    sys = systemClient(URL!);
    store = new FixerDirectoryStore(sys as unknown as SystemPrismaService, { reconcile: async (orgId) => void reconciled.push(orgId) });
    await wipe();
  });
  afterAll(async () => {
    await wipe();
    await sys.$disconnect();
  });
  beforeEach(async () => {
    reconciled.length = 0;
    await wipe();
  });

  it('grava a conta e o acesso calculado (e-mail em minúsculas) e pede a reconciliação da licença', async () => {
    await applySnapshot({ orgs: [org(A)], members: [mem(A, 'u1', 1, { accountRole: 'owner' })] }, store);
    expect(await sys.orgProfile.findUnique({ where: { orgId: A } })).toMatchObject({ name: `Oficina ${A.slice(0, 4)}`, status: 'active', billingPartyId: P });
    expect(await members(A)).toEqual([{ keycloakId: 'u1', accountRole: 'owner', status: 'active', version: 1, email: 'u1@x.com', access: fx(['invoices.read']) }]);
    expect(reconciled).toEqual([A]);
  });

  it('versão menor nunca sobrescreve; igual reaplica (idempotente); o evento sem e-mail mantém o gravado', async () => {
    await store.applyAccess({ orgId: A, keycloakSub: 'u1', userId: uid(1), email: 'a@x.com', accountRole: 'member', access: fx(['payables.read']), version: 3 });
    await store.applyAccess({ orgId: A, keycloakSub: 'u1', userId: uid(1), email: null, accountRole: 'member', access: fx(['invoices.read']), version: 2 });
    expect((await members(A))[0]).toMatchObject({ version: 3, access: fx(['payables.read']), email: 'a@x.com' });
    await store.applyAccess({ orgId: A, keycloakSub: 'u1', userId: uid(1), email: null, accountRole: 'admin', access: fx(['access.manage']), version: 4 });
    expect((await members(A))[0]).toMatchObject({ version: 4, accountRole: 'admin', access: fx(['access.manage']), email: 'a@x.com' });
  });

  it('desativado fica marcado; o estado anterior chegando atrasado NÃO o reativa; versão maior reativa', async () => {
    await store.applyAccess({ orgId: A, keycloakSub: 'u1', userId: uid(1), email: 'a@x.com', accountRole: 'member', access: fx(['invoices.read']), version: 4 });
    await store.removeMember(A, 'u1', 5);
    expect((await members(A))[0]).toMatchObject({ status: 'disabled', version: 5, access: [] });
    await store.applyAccess({ orgId: A, keycloakSub: 'u1', userId: uid(1), email: null, accountRole: 'member', access: fx(['invoices.read']), version: 5 });
    await store.applyAccess({ orgId: A, keycloakSub: 'u1', userId: uid(1), email: null, accountRole: 'member', access: fx(['invoices.read']), version: 4 });
    expect((await members(A))[0]).toMatchObject({ status: 'disabled', version: 5 });
    await store.applyAccess({ orgId: A, keycloakSub: 'u1', userId: uid(1), email: null, accountRole: 'member', access: fx(['invoices.read']), version: 6 });
    expect((await members(A))[0]).toMatchObject({ status: 'active', version: 6 });
  });

  it('quem o diretório deixou de listar fica desativado (com a versão que tinha) e não conta mais', async () => {
    await applySnapshot({ orgs: [org(A)], members: [mem(A, 'u1', 1, { accountRole: 'owner' }), mem(A, 'saiu', 2, { version: 7 })] }, store);
    const r = await applySnapshot({ orgs: [org(A)], members: [mem(A, 'u1', 1, { accountRole: 'owner' })] }, store);
    expect(r.removed).toBe(1);
    expect((await members(A)).map((m) => [m.keycloakId, m.status, m.version])).toEqual([['saiu', 'disabled', 7], ['u1', 'active', 1]]);
    expect(await store.countMembers()).toBeGreaterThanOrEqual(1);
    expect(await store.memberSubsOf(A)).toEqual(['u1']);
    // A mesma versão de antes (diretório lido antes da saída) não o reativa.
    await applySnapshot({ orgs: [org(A)], members: [mem(A, 'u1', 1, { accountRole: 'owner' }), mem(A, 'saiu', 2, { version: 7 })] }, store);
    expect((await members(A)).find((m) => m.keycloakId === 'saiu')?.status).toBe('disabled');
  });

  it('só remove dentro das organizações do snapshot; a ausente mantém os membros', async () => {
    await applySnapshot({ orgs: [org(B)], members: [mem(B, 'uB', 3, { accountRole: 'owner' })] }, store);
    await applySnapshot({ orgs: [org(A)], members: [mem(A, 'uA', 4, { accountRole: 'owner' })] }, store);
    expect((await members(B)).map((m) => m.status)).toEqual(['active']);
  });
});
