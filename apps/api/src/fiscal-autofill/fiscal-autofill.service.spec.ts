import { TEST_ORG } from '../../test/setup.js';
import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { decide, FiscalAutofillService } from './fiscal-autofill.service.js';

const CNPJ = '11222333000181';
const SAME_ROOT = '11222333000262';
const OTHER = '00000000000191';
const actor = { id: 'u1', ip: '127.0.0.1' };

type Row = Record<string, unknown>;

/** Prisma em memória com o que o serviço usa (singleton por tenant, como no banco). */
function fakeDb(init: { settings?: Row | null; provenance?: Row[]; profile?: Row | null; credential?: Row | null; orders?: Row[] } = {}) {
  const state = {
    credential: init.credential === undefined ? null : init.credential,
    orders: init.orders ?? [],
    settings: init.settings === undefined ? null : init.settings,
    provenance: new Map((init.provenance ?? []).map((p) => [p.field as string, { orgId: TEST_ORG, ...p }])),
    profile: init.profile === undefined ? null : init.profile,
    audit: [] as Row[],
  };
  const db = {
    tenantFiscalSettings: {
      findUnique: vi.fn(async () => (state.settings ? { ...state.settings } : null)),
      update: vi.fn(async ({ data }: { data: Row }) => (state.settings = { ...state.settings, ...data })),
      upsert: vi.fn(async ({ create, update }: { create: Row; update: Row }) => (state.settings = state.settings ? { ...state.settings, ...update } : { ...create })),
    },
    fiscalFieldProvenance: {
      findMany: vi.fn(async () => [...state.provenance.values()]),
      upsert: vi.fn(async ({ where, create, update }: { where: { orgId_field: { field: string } }; create: Row; update: Row }) => {
        const k = where.orgId_field.field;
        const row = state.provenance.has(k) ? { ...state.provenance.get(k), ...update } : create;
        state.provenance.set(k, row as never);
        return row;
      }),
      deleteMany: vi.fn(async ({ where }: { where: { field: { in: string[] } } }) => {
        for (const f of where.field.in) state.provenance.delete(f);
      }),
    },
    tenantTaxProfile: {
      findFirst: vi.fn(async () => (state.profile ? { orgId: TEST_ORG, ...state.profile } : null)),
      update: vi.fn(async ({ data }: { data: Row }) => (state.profile = { ...state.profile, ...data })),
      updateMany: vi.fn(async ({ data }: { data: Row }) => {
        if (state.profile) state.profile = { ...state.profile, ...data };
      }),
      create: vi.fn(async ({ data }: { data: Row }) => (state.profile = { ...data })),
    },
    fiscalCredential: {
      findFirst: vi.fn(async () => (state.credential ? { orgId: TEST_ORG, ...state.credential } : null)),
      update: vi.fn(async ({ data }: { data: Row }) => (state.credential = { ...state.credential, ...data })),
    },
    serviceOrder: {
      findFirst: vi.fn(async () => [...state.orders].sort((a, b) => (a.closedAt as Date).getTime() - (b.closedAt as Date).getTime())[0] ?? null),
      findMany: vi.fn(async ({ where }: { where: { closedAt: { gte: Date; lt: Date } } }) => state.orders.filter((o) => (o.closedAt as Date) >= where.closedAt.gte && (o.closedAt as Date) < where.closedAt.lt)),
    },
    fiscalAuditLog: { create: vi.fn(async ({ data }: { data: Row }) => state.audit.push(data)) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)),
  };
  return { db, state };
}

const lookupResult = (over: { simples?: boolean | null; cnae?: string | null; uf?: string; ibge?: string | null; secondary?: string[] } = {}) => ({
  cnpj: CNPJ,
  razao_social: 'OFICINA DO ZE LTDA',
  endereco: { uf: over.uf ?? 'PE' },
  cnae_principal: over.cnae === null ? null : { codigo: over.cnae ?? '45.20-0-01', descricao: 'Serviços de manutenção e reparação mecânica de veículos automotores' },
  telefones: [],
  emails: [],
  inscricoes_estaduais: [],
  fiscal: { municipalityIbge: over.ibge === undefined ? '2611606' : over.ibge, simples: over.simples === undefined ? true : over.simples, secondaryCnaes: over.secondary ?? [] },
});

interface Extra {
  nfse?: { enabled: boolean; aliquota: ReturnType<typeof vi.fn> };
  integra?: { enabled: boolean; rbt12: ReturnType<typeof vi.fn>; regime: ReturnType<typeof vi.fn> };
}

function make(init: Parameters<typeof fakeDb>[0] = {}, lookup: unknown = lookupResult(), extra: Extra = {}) {
  const { db, state } = fakeDb(init);
  const cnpjLookup = { lookup: vi.fn(async () => (lookup instanceof Error ? Promise.reject(lookup) : lookup)) };
  // A empresa é o titular do control plane. No fake, `state.settings.cnpj` faz o papel do titular escolhido (o banco real só guarda `partyId`):
  // `bindDocument` escolhe o titular do certificado, como o FiscalPartyService real (que o cadastra na conta se faltar).
  const asParty = () => (state.settings?.cnpj ? { partyId: 'p1', cnpj: String(state.settings.cnpj), legalName: 'OFICINA DO ZE LTDA', tradeName: null, status: 'active' as const } : null);
  const party = {
    current: vi.fn(async () => asParty()),
    bindDocument: vi.fn(async (cnpj: string, _legalName: string | undefined) => {
      state.settings = { orgId: TEST_ORG, cnae: null, lc116Item: null, municipalityIbge: null, taxRegime: null, issRate: null, municipalServiceCode: null, ufCode: null, ...state.settings, cnpj };
      return asParty()!;
    }),
  };
  const credentials = {
    openMaterial: vi.fn(async () => ({ environment: 'PRODUCTION', keyPem: 'k', certPem: 'c', chainPem: [] })),
  };
  const service = new FiscalAutofillService(db as never, cnpjLookup as never, credentials as never, party as never, extra.nfse as never, extra.integra as never);
  return { service, state, db, cnpjLookup, credentials, party };
}

const field = (r: Awaited<ReturnType<FiscalAutofillService['run']>>, f: string) => r.fields.find((x) => x.field === f);

describe('FiscalAutofillService.run', () => {
  it('oficina nova do Simples: empresa, município, regime, CNAE e serviço 14.01, com a origem de cada um', async () => {
    const { service, state, party } = make();
    const r = await service.run({ cnpj: '11.222.333/0001-81' }, actor);

    expect(party.bindDocument).toHaveBeenCalledWith(CNPJ, 'OFICINA DO ZE LTDA'); // razão social da Receita só para cadastrar o titular, se faltar
    expect(state.settings).toMatchObject({ ufCode: 26 });
    expect(state.settings).toMatchObject({ municipalityIbge: '2611606', taxRegime: 'SIMPLES', cnae: '4520001', lc116Item: '14.01' });
    expect(r).toMatchObject({ cnpj: CNPJ, reset: 'NENHUM', needsRegime: false, simplesOptant: true });
    expect(field(r, 'lc116Item')).toMatchObject({ outcome: 'PREENCHIDO', source: 'TAX_RULES_DEFAULT', confidence: 'INFERIDO' });
    expect(state.provenance.get('taxRegime')).toMatchObject({ source: 'CNPJ_LOOKUP', confidence: 'OFICIAL' });
    expect(state.provenance.get('simplesOptant')).toMatchObject({ evidence: { optant: true } });
    expect(r.steps.map((s) => `${s.step}:${s.status}`)).toEqual(['CNPJ_LOOKUP:OK', 'SERVICO:OK', 'ISS:PULADO', 'REGIME:PULADO', 'RBT12:SEM_DADO', 'ICMS_VENDA:PULADO']);
    expect(state.audit[0]).toMatchObject({ action: 'autofill.run', userId: 'u1' });
  });

  it('não optante do Simples: regime fica vazio e a tela pergunta (pergunta guiada)', async () => {
    const { service, state } = make({}, lookupResult({ simples: false }));
    const r = await service.run({ cnpj: CNPJ }, actor);
    expect(state.settings!.taxRegime).toBeNull();
    expect(r).toMatchObject({ needsRegime: true, simplesOptant: false });
    expect(field(r, 'taxRegime')).toMatchObject({ outcome: 'SEM_DADO' });
  });

  it('Presumido com ICMS da venda vazio: usa a alíquota interna de PE, estimada, e derruba a validação do contador', async () => {
    const settings = { orgId: TEST_ORG, cnpj: CNPJ, ufCode: 26, taxRegime: 'PRESUMIDO', municipalityIbge: '2611606', cnae: '4520001', lc116Item: '14.01' };
    const { service, state } = make({ settings, provenance: [{ field: 'taxRegime', source: 'MANUAL' }], profile: { icmsSalePct: null, reviewedBy: 'Contador', reviewedAt: new Date() } }, lookupResult({ simples: false }));
    const r = await service.run({}, actor);
    expect(state.profile).toMatchObject({ icmsSalePct: '20.5', reviewedBy: null, reviewedAt: null });
    expect(field(r, 'icmsSalePct')).toMatchObject({ outcome: 'PREENCHIDO', value: '20.5', confidence: 'ESTIMADO' });
    expect(state.settings!.taxRegime).toBe('PRESUMIDO');
  });

  it('Presumido fora de PE: sem alíquota da UF, não inventa', async () => {
    const settings = { orgId: TEST_ORG, cnpj: CNPJ, ufCode: 35, taxRegime: 'PRESUMIDO' };
    const { service, state } = make({ settings, provenance: [{ field: 'taxRegime', source: 'MANUAL' }] }, lookupResult({ simples: false, uf: 'SP' }));
    const r = await service.run({}, actor);
    expect(state.profile).toBeNull();
    expect(r.steps.find((s) => s.step === 'ICMS_VENDA')).toMatchObject({ status: 'SEM_DADO' });
  });

  it('valor digitado diferente da fonte vira CONFLITO e fica como está (R1)', async () => {
    const settings = { orgId: TEST_ORG, cnpj: CNPJ, municipalityIbge: '2607901', taxRegime: null, cnae: null, lc116Item: null };
    const { service, state } = make({ settings, provenance: [{ field: 'municipalityIbge', source: 'MANUAL' }] });
    const r = await service.run({}, actor);
    expect(field(r, 'municipalityIbge')).toMatchObject({ outcome: 'CONFLITO', value: '2611606', previous: '2607901' });
    expect(state.settings!.municipalityIbge).toBe('2607901');
    expect(state.provenance.get('municipalityIbge')).toMatchObject({ source: 'MANUAL' });
  });

  it('valor automático anterior é atualizado quando a fonte muda', async () => {
    const settings = { orgId: TEST_ORG, cnpj: CNPJ, municipalityIbge: '2607901' };
    const { service, state } = make({ settings, provenance: [{ field: 'municipalityIbge', source: 'CNPJ_LOOKUP' }] });
    const r = await service.run({}, actor);
    expect(field(r, 'municipalityIbge')).toMatchObject({ outcome: 'PREENCHIDO', previous: '2607901' });
    expect(state.settings!.municipalityIbge).toBe('2611606');
  });

  it('saiu do Simples: regime automático é limpo; regime digitado vira aviso', async () => {
    const auto = make({ settings: { orgId: TEST_ORG, cnpj: CNPJ, taxRegime: 'SIMPLES' }, provenance: [{ field: 'taxRegime', source: 'CNPJ_LOOKUP' }] }, lookupResult({ simples: false }));
    const r1 = await auto.service.run({}, actor);
    expect(field(r1, 'taxRegime')).toMatchObject({ outcome: 'LIMPO', previous: 'SIMPLES' });
    expect(auto.state.settings!.taxRegime).toBeNull();
    expect(r1.needsRegime).toBe(true);

    const manual = make({ settings: { orgId: TEST_ORG, cnpj: CNPJ, taxRegime: 'SIMPLES' }, provenance: [{ field: 'taxRegime', source: 'MANUAL' }] }, lookupResult({ simples: false }));
    const r2 = await manual.service.run({}, actor);
    expect(field(r2, 'taxRegime')).toMatchObject({ outcome: 'CONFLITO' });
    expect(manual.state.settings!.taxRegime).toBe('SIMPLES');
  });

  it('CNAE sem serviço na tabela (comércio de peças): usa 14.01 como estimado', async () => {
    const { service } = make({}, lookupResult({ cnae: '4530703' }));
    const r = await service.run({ cnpj: CNPJ }, actor);
    expect(field(r, 'lc116Item')).toMatchObject({ outcome: 'PREENCHIDO', value: '14.01', confidence: 'ESTIMADO' });
    expect(r.steps.find((s) => s.step === 'SERVICO')).toMatchObject({ status: 'SEM_DADO' });
  });

  it('autopeças com oficina nas secundárias: serviço inferido da CNAE secundária', async () => {
    const { service, state } = make({}, lookupResult({ cnae: '4530703', secondary: ['4511101', '4520001', '4520002'] }));
    const r = await service.run({ cnpj: CNPJ }, actor);
    expect(field(r, 'lc116Item')).toMatchObject({ outcome: 'PREENCHIDO', value: '14.01', confidence: 'INFERIDO' });
    expect((state.provenance.get('lc116Item') as { reference?: string } | undefined)?.reference).toMatch(/^CNAE secundária 4520001/);
    expect(state.settings!.cnae).toBe('4530703');
  });

  it('consulta de CNPJ fora do ar: escolhe o titular e segue', async () => {
    const { service, state, party } = make({}, new HttpException('Serviço de consulta de CNPJ indisponível.', 502));
    const r = await service.run({ cnpj: CNPJ }, actor);
    expect(party.bindDocument).toHaveBeenCalledWith(CNPJ, undefined); // sem razão social: o titular só é escolhido se a conta já o tem
    expect(r.steps.map((s) => s.status)).toEqual(['FALHOU', 'PULADO', 'PULADO', 'PULADO', 'PULADO', 'PULADO']);
    expect(state.settings!.taxRegime).toBeNull();
    expect(r.needsRegime).toBe(true);
  });

  it('certificado de outra empresa (outra raiz): zera município, ISS, regime e perfil de imposto', async () => {
    const settings = { orgId: TEST_ORG, cnpj: OTHER, municipalityIbge: '5300108', issRate: '5', municipalServiceCode: 'X1', taxRegime: 'REAL', cnae: '1', lc116Item: '1.01' };
    const { service, state, db } = make({ settings, provenance: [{ field: 'taxRegime', source: 'MANUAL' }], profile: { rbt12: '900000', reviewedBy: 'C' } });
    const r = await service.run({ cnpj: CNPJ }, actor);
    expect(r.reset).toBe('EMPRESA');
    expect(db.tenantTaxProfile.updateMany).toHaveBeenCalled();
    expect(state.profile).toMatchObject({ rbt12: null, reviewedBy: null });
    // Depois do reset, o valor manual antigo não bloqueia: o regime novo vem da consulta.
    expect(state.settings).toMatchObject({ taxRegime: 'SIMPLES', issRate: null, municipalServiceCode: null, municipalityIbge: '2611606' });
  });

  it('outro estabelecimento da mesma raiz: zera só o que é do local e mantém o regime', async () => {
    const settings = { orgId: TEST_ORG, cnpj: SAME_ROOT, municipalityIbge: '5300108', issRate: '5', taxRegime: 'PRESUMIDO' };
    const { service, state, db } = make({ settings, provenance: [{ field: 'taxRegime', source: 'MANUAL' }] }, lookupResult({ simples: false }));
    const r = await service.run({ cnpj: CNPJ }, actor);
    expect(r.reset).toBe('MUNICIPIO');
    expect(db.tenantTaxProfile.updateMany).not.toHaveBeenCalled();
    expect(state.settings).toMatchObject({ taxRegime: 'PRESUMIDO', issRate: null, municipalityIbge: '2611606' });
  });

  it('sem empresa escolhida nem CNPJ informado: erro claro', async () => {
    await expect(make().service.run({}, actor)).rejects.toThrow(/certificado ou escolha a empresa/);
    await expect(make().service.run({ cnpj: '123' }, actor)).rejects.toThrow(/CNPJ inválido/);
  });
});

describe('FiscalAutofillService.run: prefeitura e Receita', () => {
  describe('ISS pela NFS-e Nacional', () => {
    const nfse = (result: unknown) => ({ enabled: true, aliquota: vi.fn(async () => result) });

    it('preenche a alíquota vigente da prefeitura, oficial, com o código nacional do serviço', async () => {
      const n = nfse({ current: { pct: 5, from: '2024-01-01', to: null }, message: null });
      const { service, state } = make({}, lookupResult(), { nfse: n });
      const r = await service.run({ cnpj: CNPJ }, actor);
      expect(n.aliquota).toHaveBeenCalledWith(expect.anything(), '2611606', '140101', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
      expect(state.settings!.issRate).toBe('5');
      expect(state.provenance.get('issRate')).toMatchObject({ source: 'NFSE_PARAMETROS', confidence: 'OFICIAL', reference: 'serviço 14.01.01, vigente desde 01/01/2024' });
      expect(r.steps.find((s) => s.step === 'ISS')?.status).toBe('OK');
    });

    it('alíquota fora de 2% a 5% não é gravada', async () => {
      const { service, state } = make({}, lookupResult(), { nfse: nfse({ current: { pct: 50, from: '2024-01-01', to: null }, message: null }) });
      const r = await service.run({ cnpj: CNPJ }, actor);
      expect(state.settings!.issRate).toBeNull();
      expect(r.steps.find((s) => s.step === 'ISS')).toMatchObject({ status: 'SEM_DADO', detail: expect.stringMatching(/fora da faixa/) });
    });

    it('valor digitado não é trocado: vira conflito', async () => {
      const settings = { orgId: TEST_ORG, cnpj: CNPJ, ufCode: 26, taxRegime: 'SIMPLES', municipalityIbge: '2611606', cnae: '4520001', lc116Item: '14.01', issRate: '3' };
      const { service, state } = make({ settings, provenance: [{ field: 'issRate', source: 'MANUAL' }] }, lookupResult(), { nfse: nfse({ current: { pct: 5, from: '2024-01-01', to: null }, message: null }) });
      const r = await service.run({}, actor);
      expect(state.settings!.issRate).toBe('3');
      expect(field(r, 'issRate')).toMatchObject({ outcome: 'CONFLITO', value: '5', previous: '3' });
    });

    it('prefeitura fora do ar não derruba o resto', async () => {
      const n = { enabled: true, aliquota: vi.fn(async () => Promise.reject(new Error('timeout'))) };
      const { service, state } = make({}, lookupResult(), { nfse: n });
      const r = await service.run({ cnpj: CNPJ }, actor);
      expect(r.steps.find((s) => s.step === 'ISS')?.status).toBe('FALHOU');
      expect(state.settings!.taxRegime).toBe('SIMPLES');
    });
  });

  describe('RBT12', () => {
    const monthsAgo = (n: number) => {
      const d = new Date();
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 15, 15));
    };
    const order = (n: number, parts: number, labor: number) => ({ closedAt: monthsAgo(n), partLines: [{ quantity: 1, unitPrice: parts }], serviceLines: [{ price: labor, hoursActual: null }] });
    const yearOfOrders = Array.from({ length: 13 }, (_, i) => order(i + 1, 1000, 500));

    it('sem a Receita: estima pelas OS dos 12 meses fechados, estimada, e derruba o aceite antigo', async () => {
      const { service, state } = make({ profile: { rbt12: null, reviewedBy: 'C', reviewedAt: new Date() }, orders: yearOfOrders });
      const r = await service.run({ cnpj: CNPJ }, actor);
      expect(state.profile).toMatchObject({ rbt12: '18000', reviewedBy: null, reviewedAt: null });
      expect(state.settings).not.toHaveProperty('rbt12');
      expect(state.provenance.get('rbt12')).toMatchObject({ source: 'FIXER_ESTIMATE', confidence: 'ESTIMADO', reference: expect.stringMatching(/^OS de \d{2}\/\d{4} a \d{2}\/\d{4}$/) });
      expect(r.steps.find((s) => s.step === 'RBT12')?.status).toBe('OK');
    });

    it('menos de 12 meses de histórico: sem valor, com o motivo', async () => {
      const { service, state } = make({ orders: [order(3, 1000, 0)] });
      const r = await service.run({ cnpj: CNPJ }, actor);
      expect(state.profile).toBeNull();
      expect(r.steps.find((s) => s.step === 'RBT12')).toMatchObject({ status: 'SEM_DADO', detail: expect.stringMatching(/12 meses/) });
    });

    it('estimativa nunca troca valor digitado', async () => {
      const { service, state } = make({ profile: { rbt12: '500000' }, provenance: [{ field: 'rbt12', source: 'MANUAL' }], orders: yearOfOrders });
      await service.run({ cnpj: CNPJ }, actor);
      expect(state.profile).toMatchObject({ rbt12: '500000' });
    });

    it('com consentimento e Integra Contador: RBT12 oficial do PGDAS-D por cima da estimativa', async () => {
      const fatos = { periodoDeclaracao: '202609', receitaComStPct: '53.68', receitaMonofasicaPct: '53.68', sublimite: '3600000.00' };
      const integra = { enabled: true, rbt12: vi.fn(async () => ({ status: 'OK', data: { pa: '202610', rbt12: '250000.00', rbt12Real: '230000.00', proporcional: true, mesesAtividade: 11, numeroDeclaracao: '123', fatos } })), regime: vi.fn() };
      const { service, state } = make({ credential: { taxDataConsent: true }, profile: { rbt12: '18000' }, provenance: [{ field: 'rbt12', source: 'FIXER_ESTIMATE', confidence: 'ESTIMADO' }], orders: yearOfOrders }, lookupResult(), { integra });
      await service.run({ cnpj: CNPJ }, actor);
      expect(state.profile).toMatchObject({ rbt12: '250000.00' });
      expect(state.settings).not.toHaveProperty('rbt12');
      expect(state.provenance.get('rbt12')).toMatchObject({ source: 'INTEGRA_PGDASD', confidence: 'OFICIAL', reference: 'PGDAS-D 09/2026, declaração 123', evidence: { rbt12Real: '230000.00', proporcional: true, mesesAtividade: 11, fatos } });
    });

    it('Integra Contador sem consentimento: não consulta a Receita', async () => {
      const integra = { enabled: true, rbt12: vi.fn(), regime: vi.fn() };
      const { service } = make({ credential: { taxDataConsent: false }, orders: yearOfOrders }, lookupResult(), { integra });
      await service.run({ cnpj: CNPJ }, actor);
      expect(integra.rbt12).not.toHaveBeenCalled();
    });
  });

  describe('regime pelos DARF', () => {
    it('não optante com consentimento: regime inferido dos pagamentos', async () => {
      const integra = { enabled: true, rbt12: vi.fn(), regime: vi.fn(async () => ({ status: 'OK', data: { regimeInferido: 'PRESUMIDO', motivo: 'DARF 2089 e 8109 em 2026' } })) };
      const { service, state } = make({ credential: { taxDataConsent: true } }, lookupResult({ simples: false }), { integra });
      const r = await service.run({ cnpj: CNPJ }, actor);
      expect(state.settings!.taxRegime).toBe('PRESUMIDO');
      expect(state.provenance.get('taxRegime')).toMatchObject({ source: 'INTEGRA_PAGAMENTOS', confidence: 'INFERIDO' });
      expect(r.needsRegime).toBe(false);
      // O ICMS padrão do Presumido entra no mesmo run.
      expect(field(r, 'icmsSalePct')).toMatchObject({ outcome: 'PREENCHIDO' });
    });

    it('sem consentimento: aguarda a autorização e a tela pergunta', async () => {
      const integra = { enabled: true, rbt12: vi.fn(), regime: vi.fn() };
      const { service } = make({ credential: { taxDataConsent: false } }, lookupResult({ simples: false }), { integra });
      const r = await service.run({ cnpj: CNPJ }, actor);
      expect(r.steps.find((s) => s.step === 'REGIME')?.status).toBe('AGUARDANDO_CONSENTIMENTO');
      expect(r.needsRegime).toBe(true);
    });
  });
});

describe('FiscalAutofillService.setConsent', () => {
  it('liga com autor e data, e registra na auditoria', async () => {
    const { service, state } = make({ credential: { taxDataConsent: false } });
    const r = await service.setConsent(true, actor);
    expect(state.credential).toMatchObject({ taxDataConsent: true, taxDataConsentById: 'u1' });
    expect(r.taxDataConsent).toMatchObject({ enabled: true });
    expect(state.audit[0]).toMatchObject({ action: 'autofill.consent.on' });
  });

  it('sem certificado não há o que autorizar', async () => {
    const { service } = make();
    await expect(service.setConsent(true, actor)).rejects.toBeInstanceOf(HttpException);
  });
});

describe('FiscalAutofillService.provenance', () => {
  it('lista as origens e separa o fato "optante do Simples"', async () => {
    const { service } = make({ provenance: [{ field: 'taxRegime', source: 'CNPJ_LOOKUP', confidence: 'OFICIAL' }, { field: 'simplesOptant', source: 'CNPJ_LOOKUP', confidence: 'OFICIAL', evidence: { optant: false } }] });
    const r = await service.provenance();
    expect(r.simplesOptant).toBe(false);
    expect(r.fields.map((f) => f.field)).toEqual(['taxRegime']);
  });
});

describe('decide (R1)', () => {
  it('cobre vazio, igual, automático e manual', () => {
    expect(decide('issRate', null, null, undefined).outcome).toBe('SEM_DADO');
    expect(decide('issRate', '2.50', '2.5', undefined).outcome).toBe('IGUAL');
    expect(decide('issRate', null, '2', { source: 'MANUAL' }).outcome).toBe('PREENCHIDO');
    expect(decide('issRate', '3', '2', { source: 'NFSE_PARAMETROS' }).outcome).toBe('PREENCHIDO');
    expect(decide('issRate', '3', '2', { source: 'MANUAL' }).outcome).toBe('CONFLITO');
    // Valor anterior à proveniência: não se sabe de onde veio, então é tratado como digitado.
    expect(decide('issRate', '3', '2', undefined).outcome).toBe('CONFLITO');
  });
});
