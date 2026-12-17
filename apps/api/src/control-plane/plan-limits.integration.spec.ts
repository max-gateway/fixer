import type { PrismaClient } from '@fixer/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { systemClient, tenantClient } from '../../test/db.js';
import { acquireDbLock } from '../../test/fiscal/db-lock.js';
import { OTHER_ORG, TEST_ORG } from '../../test/setup.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import type { SystemPrismaService } from '../prisma/system-prisma.service.js';
import type { ControlPlaneClient } from './control-plane.client.js';
import type { ControlPlaneConfig } from './control-plane.config.js';
import { LicenseService } from './license.service.js';
import { monthStart, PlanLimits } from './plan-limits.service.js';
import { UsageReporter } from './usage-reporter.service.js';

/** Limites do plano e reporte de uso contra Postgres REAL com RLS. Só roda com FISCAL_TEST_DATABASE_URL. */
const URL = process.env.FISCAL_TEST_DATABASE_URL;
const A = TEST_ORG;
const B = OTHER_ORG;

describe('monthStart', () => {
  it('é o primeiro instante do mês em Brasília', () => {
    expect(monthStart(new Date('2026-10-15T12:00:00Z')).toISOString()).toBe('2026-10-01T03:00:00.000Z');
    expect(monthStart(new Date('2026-11-01T01:00:00Z')).toISOString()).toBe('2026-10-01T03:00:00.000Z'); // 31/10 22h em Brasília
    expect(monthStart(new Date('2026-11-01T03:00:00Z')).toISOString()).toBe('2026-11-01T03:00:00.000Z');
  });
});

describe.skipIf(!URL)('Limites do plano (Postgres, RLS)', () => {
  let db: PrismaClient;
  let sys: PrismaClient;
  let release: () => Promise<void>;
  const inOrg = <T>(org: string, fn: () => Promise<T>) => TenantContext.run(org, fn);
  const build = () => {
    const license = new LicenseService(db as never, {} as never);
    return { license, limits: new PlanLimits(db as never, license) };
  };
  /** Licença completa do Fixer (como o control plane entrega), com `over` por cima. */
  const FULL = { 'fixer.users': null, 'fixer.service_orders_per_month': null, 'fixer.fiscal': true };
  const setLicense = (org: string, over: Record<string, unknown> | null, mode = 'full') =>
    inOrg(org, async () => {
      await db.orgLicense.deleteMany();
      if (over) await db.orgLicense.create({ data: { mode, version: 1, entitlements: { ...FULL, ...over } } });
    });
  let n = 0;
  /** Pessoa da conta, como o control plane a projeta (acesso calculado). */
  const member = (org: string, kc: string, permissions: string[] = ['invoices.read'], status = 'active') =>
    inOrg(org, () =>
      db.orgMembership.create({
        data: { keycloakId: kc, userId: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, email: `${kc}@x.test`, accountRole: 'member', status, access: [{ namespace: 'fixer', grants: [{ stores: '*', permissions }] }] },
      }),
    );
  const order = async (org: string, tag: string, createdAt: Date = new Date()) =>
    inOrg(org, async () => {
      const u = await db.user.upsert({ where: { orgId_keycloakId: { orgId: org, keycloakId: 'orderer' } }, create: { keycloakId: 'orderer', email: 'o@x.test', name: 'o' }, update: {} });
      const c = await db.customer.create({ data: { name: tag } });
      const v = await db.vehicle.create({ data: { plate: tag, brand: 'F', model: 'P' } });
      return db.serviceOrder.create({ data: { portalToken: `pt-${tag}-${Math.random()}`, linkCode: `lc-${tag}-${Math.random()}`, customerId: c.id, vehicleId: v.id, createdById: u.id, createdAt } });
    });

  const wipe = async () => {
    for (const org of [A, B]) {
      await inOrg(org, async () => {
        await db.serviceOrderStatusLog.deleteMany();
        await db.serviceOrder.deleteMany();
        await db.vehicle.deleteMany();
        await db.customer.deleteMany();
        await db.user.deleteMany();
        await db.orgMembership.deleteMany();
        await db.orgLicense.deleteMany();
      });
    }
    await sys.orgCounter.deleteMany({ where: { orgId: { in: [A, B] } } });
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
  beforeEach(wipe);

  describe('pessoas (fixer.users)', () => {
    it('conta quem tem permissão do Fixer e barra mais uma acima do limite', async () => {
      const { limits } = build();
      await setLicense(A, { 'fixer.users': 2 });
      await member(A, 'u1');
      await member(A, 'u2');
      await member(A, 'sem-fixer', []); // está na conta, mas sem acesso ao Fixer: não ocupa assento
      await member(A, 'saiu', ['invoices.read'], 'disabled');
      const err = await inOrg(A, () => limits.assertActiveUserSlot()).catch((e) => e);
      expect(err.getStatus()).toBe(402);
      expect(err.getResponse()).toMatchObject({ error: 'plan_limit_reached', limit: 'fixer.users', max: 2, used: 2 });
      expect(await inOrg(A, () => limits.userSeats())).toEqual({ max: 2, used: 2 });
    });

    it('cota null (sem limite) não barra', async () => {
      await setLicense(A, {});
      await member(A, 'x');
      await expect(inOrg(A, () => build().limits.assertActiveUserSlot())).resolves.toBeUndefined();
    });

    it('licença sem a cota é erro de contrato: 503, nunca liberação', async () => {
      await inOrg(A, () => db.orgLicense.create({ data: { mode: 'full', version: 1, entitlements: { 'fixer.fiscal': true } } }));
      const err = await inOrg(A, () => build().limits.assertActiveUserSlot()).catch((e) => e);
      expect(err.getStatus()).toBe(503);
      expect(err.getResponse()).toMatchObject({ error: 'licence_contract', key: 'fixer.users' });
    });

    it('o limite de uma organização não afeta a outra', async () => {
      const { limits } = build();
      await setLicense(A, { 'fixer.users': 1 });
      await setLicense(B, { 'fixer.users': 5 });
      await member(A, 'a1');
      await member(B, 'b1');
      await member(B, 'b2');
      await expect(inOrg(A, () => limits.assertActiveUserSlot())).rejects.toMatchObject({ status: 402 });
      await expect(inOrg(B, () => limits.assertActiveUserSlot())).resolves.toBeUndefined();
    });
  });

  describe('ordens por mês', () => {
    it('conta só as do mês corrente e barra a que passa do limite', async () => {
      const { limits } = build();
      await setLicense(A, { 'fixer.service_orders_per_month': 2 });
      await order(A, 'MES-OLD', new Date(Date.now() - 40 * 86_400_000)); // mês passado: não conta
      await order(A, 'MES-1');
      await expect(inOrg(A, () => limits.assertOrderSlot())).resolves.toBeUndefined();
      await order(A, 'MES-2');
      const err = await inOrg(A, () => limits.assertOrderSlot()).catch((e) => e);
      expect(err.getStatus()).toBe(402);
      expect(err.getResponse()).toMatchObject({ error: 'plan_limit_reached', limit: 'fixer.service_orders_per_month', max: 2, used: 2 });
    });

    it('a contagem é por organização', async () => {
      const { limits } = build();
      await setLicense(A, { 'fixer.service_orders_per_month': 1 });
      await setLicense(B, { 'fixer.service_orders_per_month': 1 });
      await order(A, 'PA1');
      await expect(inOrg(A, () => limits.assertOrderSlot())).rejects.toMatchObject({ status: 402 });
      await expect(inOrg(B, () => limits.assertOrderSlot())).resolves.toBeUndefined();
    });
  });

  describe('funcionalidades', () => {
    it('flag falsa responde 402; verdadeira passa; chave ausente ou de outro tipo é erro de contrato (503)', async () => {
      const { limits } = build();
      await setLicense(A, { 'fixer.fiscal': false });
      await expect(inOrg(A, () => limits.assertFeature('fixer.fiscal'))).rejects.toMatchObject({ status: 402 });
      await expect(inOrg(A, () => limits.assertFeature('fixer.outra'))).rejects.toMatchObject({ status: 503 });
      await expect(inOrg(A, () => limits.assertFeature('fixer.users'))).rejects.toMatchObject({ status: 503 }); // cota não é flag
      await setLicense(B, {});
      await expect(inOrg(B, () => limits.assertFeature('fixer.fiscal'))).resolves.toBeUndefined();
    });
  });

  describe('UsageReporter', () => {
    const reporterWith = (client: Partial<ControlPlaneClient>) => {
      const { limits } = build();
      return new UsageReporter({ enabled: false } as ControlPlaneConfig, sys as unknown as SystemPrismaService, limits, client as ControlPlaneClient);
    };

    it('informa o consumo de cada organização COM licença, e só quando muda', async () => {
      await setLicense(A, { 'fixer.users': 9 });
      await member(A, 'r1');
      await member(A, 'r2');
      await order(A, 'RU1');
      const reportUsage = vi.fn(async (_org: string, _metric: string, _quantity: number) => true);
      const reporter = reporterWith({ reportUsage });
      // O reporte varre TODAS as organizações com licença no banco: o teste olha só as chamadas das dele (hermético).
      const mine = () => reportUsage.mock.calls.filter(([org]) => org === A || org === B);
      await reporter.runOnce();
      expect(mine()).toHaveLength(2);
      expect(reportUsage).toHaveBeenCalledWith(A, 'users', 2); // r1 e r2 (quem tem acesso ao Fixer; o "orderer" é só registro de domínio)
      expect(reportUsage).toHaveBeenCalledWith(A, 'service_orders_per_month', 1);
      expect(mine().every(([org]) => org === A)).toBe(true); // B não tem licença: nada é informado

      await reporter.runOnce();
      expect(mine()).toHaveLength(2); // nada mudou: nada reenviado
      await order(A, 'RU2');
      await reporter.runOnce();
      expect(mine()).toHaveLength(3); // só a métrica que mudou
      expect(mine().at(-1)).toEqual([A, 'service_orders_per_month', 2]);
    });

    it('a falha de uma organização não impede as outras e é tentada de novo depois', async () => {
      await setLicense(A, { 'fixer.users': 9 });
      await setLicense(B, { 'fixer.users': 9 });
      let failA = true;
      const reportUsage = vi.fn(async (org: string, _metric: string, _quantity: number) => {
        if (org === A && failA) throw new Error('control plane fora do ar');
        return true;
      });
      const reporter = reporterWith({ reportUsage });
      await reporter.runOnce();
      expect(reportUsage.mock.calls.some(([org]) => org === B)).toBe(true);
      failA = false;
      reportUsage.mockClear();
      await reporter.runOnce();
      expect(reportUsage.mock.calls.some(([org]) => org === A)).toBe(true);
      expect(reportUsage.mock.calls.some(([org]) => org === B)).toBe(false); // B já tinha sido enviado
    });
  });
});
