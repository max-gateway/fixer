import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@fixer/db';
import type { EntitlementSnapshot } from '@max-gateway/tenancy';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { systemClient, tenantClient } from '../../test/db.js';
import { acquireDbLock } from '../../test/fiscal/db-lock.js';
import { OTHER_ORG, TEST_ORG } from '../../test/setup.js';
import type { SystemPrismaService } from '../prisma/system-prisma.service.js';
import { FixerDirectoryStore } from '../tenancy/fixer-directory.store.js';
import { FixerTenantDirectory } from '../tenancy/fixer-tenant-directory.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { ControlPlaneEventsConsumer, type ControlPlaneEvent } from './control-plane-events.consumer.js';
import type { ControlPlaneConfig } from './control-plane.config.js';
import { LicenseService } from './license.service.js';

/**
 * Licença e acesso dos membros por evento do control plane, contra Postgres REAL e com RLS (papel `fixer_rls`).
 * Só roda com FISCAL_TEST_DATABASE_URL (banco descartável, já migrado).
 */
const URL = process.env.FISCAL_TEST_DATABASE_URL;
const A = TEST_ORG;
const B = OTHER_ORG;
const U1 = '00000000-0000-4000-8000-000000000001';
const ENT = { 'fixer.users': 5, 'fixer.service_orders_per_month': null, 'fixer.fiscal': true };

describe.skipIf(!URL)('Integração com o control plane (Postgres, RLS)', () => {
  let db: PrismaClient;
  let sys: PrismaClient;
  let release: () => Promise<void>;
  let snapshots: Record<string, EntitlementSnapshot | null | Error>;

  const snap = (over: Partial<EntitlementSnapshot> = {}): EntitlementSnapshot => ({ mode: 'full', version: 1, ent: ENT, ...over });
  const cfg = { product: 'fixer', enabled: false } as unknown as ControlPlaneConfig;
  const client = { snapshot: async (org: string) => { const s = snapshots[org]; if (s instanceof Error) throw s; return s ?? null; } };
  const services = () => {
    const license = new LicenseService(db as never, client as never);
    const store = new FixerDirectoryStore(sys as unknown as SystemPrismaService, license);
    const directory = new FixerTenantDirectory(sys as never, { catalogs: [] } as never);
    const parties = { invalidate: vi.fn() };
    return { license, store, directory, parties, consumer: new ControlPlaneEventsConsumer(cfg, license, store, parties as never) };
  };
  const evt = (org: string, type: string, data: Record<string, unknown> = {}, id = randomUUID()): ControlPlaneEvent => ({ specversion: '1.0', id, source: 'control-plane/api', type, tenantid: org, data });
  const access = (org: string, sub: string, version: number, over: Record<string, unknown> = {}) =>
    evt(org, 'identity.member_access.v1', {
      userId: U1, keycloakSub: sub, version, status: 'active', accountRole: 'member',
      access: [{ namespace: 'fixer', grants: [{ stores: '*', permissions: ['invoices.read'] }] }], ...over,
    });
  const inOrg = <T>(org: string, fn: () => Promise<T>) => TenantContext.run(org, fn);

  const wipe = async () => {
    for (const org of [A, B]) {
      await inOrg(org, async () => {
        await db.orgMembership.deleteMany();
        await db.orgLicense.deleteMany();
        await db.orgProfile.deleteMany();
      });
    }
  };

  beforeAll(async () => {
    release = await acquireDbLock(URL!);
    db = tenantClient(URL!);
    sys = systemClient(URL!);
    await wipe();
  }, 60_000);
  afterAll(async () => {
    await wipe();
    await db.$disconnect();
    await sys.$disconnect();
    await release();
  }, 60_000);
  beforeEach(async () => {
    await wipe();
    snapshots = {};
  });

  describe('acesso dos membros (identity.member_access)', () => {
    it('grava o acesso calculado; com licença, a pessoa entra com as permissões do Fixer', async () => {
      const { consumer, directory } = services();
      snapshots[A] = snap();
      await consumer.handle(evt(A, 'subscription.trial_started.v1', { product: 'fixer' }));
      expect(await consumer.handle(access(A, 'sub-1', 1))).toBe('member');
      expect(await directory.accessOf('sub-1')).toEqual([
        { orgId: A, mode: 'full', accountRole: 'member', access: [{ namespace: 'fixer', grants: [{ stores: '*', permissions: ['invoices.read'] }] }] },
      ]);
    });

    it('sem licença a pessoa não entra, mesmo com acesso calculado (fecha)', async () => {
      const { consumer, directory } = services();
      await consumer.handle(access(A, 'sub-1', 1));
      expect(await directory.accessOf('sub-1')).toEqual([]);
    });

    it('desativado sai; o evento anterior chegando depois não o traz de volta', async () => {
      const { consumer, directory } = services();
      snapshots[A] = snap();
      await consumer.handle(evt(A, 'subscription.activated.v1', { product: 'fixer' }));
      await consumer.handle(access(A, 'sub-1', 1));
      await consumer.handle(access(A, 'sub-1', 2, { status: 'disabled', access: [] }));
      await consumer.handle(access(A, 'sub-1', 1));
      expect(await directory.accessOf('sub-1')).toEqual([]);
    });

    it('RLS: cada oficina só vê as próprias linhas', async () => {
      const { consumer } = services();
      await consumer.handle(access(A, 'sub-ana', 1));
      await consumer.handle(access(B, 'sub-ana', 1));
      await consumer.handle(access(B, 'sub-bia', 1, { userId: '00000000-0000-4000-8000-000000000002' }));
      expect(await inOrg(A, () => db.orgMembership.count())).toBe(1);
      expect(await inOrg(B, () => db.orgMembership.count())).toBe(2);
    });

    it('evento fora do contrato lança (vai para a DLQ, nada gravado)', async () => {
      const { consumer } = services();
      await expect(consumer.handle(access(A, 'sub-1', 0))).rejects.toThrow();
      await expect(consumer.handle(access(A, 'sub-1', 1, { status: 'talvez' }))).rejects.toThrow();
      expect(await inOrg(A, () => db.orgMembership.count())).toBe(0);
    });

    it('eventos simultâneos do mesmo membro não colidem', async () => {
      const { consumer } = services();
      await Promise.all(Array.from({ length: 8 }, (_, i) => consumer.handle(access(A, 'sub-e', i + 1))));
      expect(await inOrg(A, () => db.orgMembership.findMany())).toEqual([expect.objectContaining({ keycloakId: 'sub-e', version: 8 })]);
    });
  });

  describe('licença', () => {
    it('sem licença gravada: modo none (ninguém entra)', async () => {
      expect(await inOrg(A, () => services().license.mode())).toBe('none');
    });

    it('os eventos do produto gravam o snapshot assinado: modo, versão e capacidades do namespace fixer', async () => {
      const { consumer, license } = services();
      snapshots[A] = snap({ version: 2 });
      expect(await consumer.handle(evt(A, 'subscription.activated.v1', { product: 'fixer' }))).toBe('refreshed');
      expect(await inOrg(A, () => license.state())).toEqual({ mode: 'full', entitlements: ENT });
      snapshots[A] = snap({ mode: 'readonly', version: 3 });
      await consumer.handle(evt(A, 'subscription.suspended.v1', { product: 'fixer' }));
      expect(await inOrg(A, () => license.mode(new Date(Date.now() + 60_000)))).toBe('readonly'); // fora do cache de 30 s
    });

    it('um snapshot mais antigo nunca sobrescreve um mais novo', async () => {
      const { consumer } = services();
      snapshots[A] = snap({ mode: 'readonly', version: 5 });
      await consumer.handle(evt(A, 'subscription.suspended.v1', { product: 'fixer' }));
      snapshots[A] = snap({ mode: 'full', version: 4 }); // chegou atrasado
      await consumer.handle(evt(A, 'subscription.activated.v1', { product: 'fixer' }));
      expect(await inOrg(A, () => db.orgLicense.findUnique({ where: { orgId: A } }))).toMatchObject({ mode: 'readonly', version: 5 });
    });

    it('titulares mudaram: esquece os titulares lidos daquela conta (o titular fiscal é relido no control plane)', async () => {
      const { consumer, parties } = services();
      expect(await consumer.handle(evt(A, 'organization.parties.changed.v1', { version: 2 }))).toBe('parties');
      expect(parties.invalidate).toHaveBeenCalledWith(A);
    });

    it('eventos de outro produto são ignorados', async () => {
      const { consumer } = services();
      snapshots[A] = snap();
      expect(await consumer.handle(evt(A, 'subscription.activated.v1', { product: 'rocket' }))).toBe('ignored');
      expect(await consumer.handle(evt(A, 'invoice.paid.v1', { product: 'fixer' }))).toBe('ignored');
      expect(await inOrg(A, () => db.orgLicense.count())).toBe(0);
    });

    it('falha ao buscar o snapshot lança (o evento será reprocessado) e preserva a licença anterior', async () => {
      const { consumer } = services();
      snapshots[A] = snap({ mode: 'readonly', version: 2 });
      await consumer.handle(evt(A, 'subscription.suspended.v1', { product: 'fixer' }));
      snapshots[A] = new Error('control plane fora do ar');
      await expect(consumer.handle(evt(A, 'entitlements.changed.v1', { product: 'fixer' }))).rejects.toThrow('fora do ar');
      expect(await inOrg(A, () => db.orgLicense.findUnique({ where: { orgId: A } }))).toMatchObject({ mode: 'readonly', version: 2 });
    });

    it('organização sem assinatura neste produto (null) perde a licença conhecida', async () => {
      const { consumer } = services();
      snapshots[A] = snap();
      await consumer.handle(evt(A, 'subscription.trial_started.v1', { product: 'fixer' }));
      snapshots[A] = null;
      await consumer.handle(evt(A, 'subscription.canceled.v1', { product: 'fixer' }));
      expect(await inOrg(A, () => db.orgLicense.count())).toBe(0);
    });

    it('reconciliação pelo diretório: modo diferente do gravado (evento perdido) busca o snapshot; igual não busca; falha só registra', async () => {
      const { license } = services();
      snapshots[A] = snap({ mode: 'readonly', version: 7 });
      await license.reconcile(A, 'readonly');
      expect(await inOrg(A, () => db.orgLicense.findUnique({ where: { orgId: A } }))).toMatchObject({ mode: 'readonly', version: 7 });
      snapshots[A] = new Error('não devia buscar');
      await expect(license.reconcile(A, 'readonly')).resolves.toBeUndefined();
      await expect(license.reconcile(A, 'full')).resolves.toBeUndefined(); // falhou ao buscar: só registra, a licença gravada segue
      expect(await inOrg(A, () => db.orgLicense.findUnique({ where: { orgId: A } }))).toMatchObject({ mode: 'readonly', version: 7 });
    });
  });
});
