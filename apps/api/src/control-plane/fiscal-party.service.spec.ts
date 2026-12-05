import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeControlPlane } from '../../test/fiscal/fake-control-plane.js';
import { TEST_ORG } from '../../test/setup.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import type { ControlPlaneConfig } from './control-plane.config.js';
import { FiscalPartyService } from './fiscal-party.service.js';

const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const CNPJ = '11222333000181';
const SAME_ROOT = '11222333000262';
const OTHER_ROOT = '11444777000161';

/** Banco do Fixer em memória: só a escolha do titular (`partyId`) e a contagem de certificados. */
function fakePrisma(credentials = 0) {
  const state: { partyId: string | null; credentials: number } = { partyId: null, credentials };
  return {
    state,
    tenantFiscalSettings: {
      findUnique: async () => (state.partyId === null ? null : { partyId: state.partyId }),
      upsert: async ({ update }: { update: { partyId: string } }) => (state.partyId = update.partyId),
    },
    fiscalCredential: { count: async () => state.credentials },
  };
}

describe('FiscalPartyService (titular fiscal lido no control plane)', () => {
  let cp: Awaited<ReturnType<typeof startFakeControlPlane>>;
  const svc = (db = fakePrisma(), cfg: Partial<ControlPlaneConfig> = { url: cp.url, apiKey: cp.apiKey }) => ({ db, party: new FiscalPartyService(cfg as ControlPlaneConfig, db as never) });
  const inOrg = <T>(fn: () => Promise<T>) => TenantContext.run(TEST_ORG, fn);

  beforeAll(async () => {
    cp = await startFakeControlPlane();
  });
  afterAll(async () => cp.close());

  it('sem titular escolhido: current é null e require é 409 fiscal_party_required', async () => {
    const { party } = svc();
    await inOrg(async () => {
      expect(await party.current()).toBeNull();
      await expect(party.require()).rejects.toMatchObject({ status: 409, response: { error: 'fiscal_party_required' } });
    });
  });

  it('escolhe titular EMPRESA ativo da conta e lê CNPJ e razão social dele (só o id fica no Fixer)', async () => {
    const company = cp.add({ orgId: TEST_ORG, kind: 'company', document: CNPJ, name: 'OFICINA DO ZE LTDA' });
    const { party, db } = svc();
    await inOrg(async () => {
      expect(await party.select(company.id)).toMatchObject({ partyId: company.id, cnpj: CNPJ, legalName: 'OFICINA DO ZE LTDA' });
      expect(db.state.partyId).toBe(company.id);
      expect(await party.current()).toMatchObject({ cnpj: CNPJ });
      // O nome muda no control plane: vale aqui depois do evento (invalidate), sem sincronizar cópia.
      company.name = 'OFICINA DO ZE EIRELI';
      party.invalidate(TEST_ORG);
      expect((await party.current())!.legalName).toBe('OFICINA DO ZE EIRELI');
    });
  });

  it('recusa titular de outra conta (404), pessoa física e inativo (422)', async () => {
    const foreign = cp.add({ orgId: OTHER_ORG, kind: 'company', document: '11444777000242', name: 'DE OUTRA CONTA LTDA' });
    const person = cp.add({ orgId: TEST_ORG, kind: 'person', document: '52998224725', name: 'Fulano' });
    const inactive = cp.add({ orgId: TEST_ORG, kind: 'company', document: '11444777000323', name: 'INATIVA LTDA', status: 'inactive' });
    const { party } = svc();
    await inOrg(async () => {
      await expect(party.select(foreign.id)).rejects.toMatchObject({ status: 404 });
      await expect(party.select(person.id)).rejects.toMatchObject({ status: 422, response: { error: 'party_not_company' } });
      await expect(party.select(inactive.id)).rejects.toMatchObject({ status: 422, response: { error: 'party_inactive' } });
    });
  });

  it('com certificado enviado: outra raiz é 409, mesma raiz (filial) passa', async () => {
    const a = cp.add({ orgId: TEST_ORG, kind: 'company', document: SAME_ROOT.replace('0262', '0343'), name: 'MATRIZ LTDA' });
    const filial = cp.add({ orgId: TEST_ORG, kind: 'company', document: SAME_ROOT, name: 'FILIAL LTDA' });
    const other = cp.add({ orgId: TEST_ORG, kind: 'company', document: OTHER_ROOT, name: 'OUTRA LTDA' });
    const db = fakePrisma(1);
    db.state.partyId = a.id;
    const { party } = svc(db);
    await inOrg(async () => {
      await expect(party.select(other.id)).rejects.toMatchObject({ status: 409, response: { error: 'credential_bound' } });
      expect(await party.select(filial.id)).toMatchObject({ cnpj: SAME_ROOT });
    });
  });

  it('cadastro pelo certificado: reaproveita o titular da conta com o CNPJ; se faltar, cadastra com a razão social da Receita', async () => {
    const cnpj = '11444777000404';
    const { party } = svc();
    await inOrg(async () => {
      await expect(party.bindDocument(cnpj, undefined)).rejects.toMatchObject({ status: 503, response: { error: 'legal_name_unavailable' } }); // nunca nome inventado
      const created = await party.bindDocument('11.444.777/0004-04', 'NOVA OFICINA LTDA');
      expect(created).toMatchObject({ cnpj, legalName: 'NOVA OFICINA LTDA' });
      expect(cp.parties.filter((p) => p.document === cnpj)).toHaveLength(1);
      expect((await party.bindDocument(cnpj, undefined)).partyId).toBe(created.partyId); // já existe: só escolhe
      expect(cp.parties.filter((p) => p.document === cnpj)).toHaveLength(1);
    });
  });

  it('CNPJ titular de OUTRA conta: o 409 document_in_use do control plane chega como está', async () => {
    cp.add({ orgId: OTHER_ORG, kind: 'company', document: '11444777000595', name: 'DONA DO CNPJ LTDA' });
    const { party } = svc();
    await inOrg(() => expect(party.bindDocument('11444777000595', 'QUALQUER LTDA')).rejects.toMatchObject({ status: 409, response: { error: 'document_in_use' } }));
  });

  it('control plane fora do ar, sem configuração ou com a chave recusada: 503 control_plane_unavailable', async () => {
    await inOrg(async () => {
      const db = fakePrisma();
      db.state.partyId = '0b7c1e2a-3d4f-4a5b-8c6d-7e8f9a0b1c2d';
      await expect(svc(db, { url: 'http://127.0.0.1:1', apiKey: 'k' }).party.current()).rejects.toMatchObject({ status: 503, response: { error: 'control_plane_unavailable' } });
      await expect(svc(db, {}).party.current()).rejects.toMatchObject({ status: 503 });
      await expect(svc(db, { url: cp.url, apiKey: 'errada' }).party.current()).rejects.toMatchObject({ status: 503 });
    });
  });
});
