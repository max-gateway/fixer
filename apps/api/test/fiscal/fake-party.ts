import type { FiscalParty, FiscalPartyService } from '../../src/control-plane/fiscal-party.service.js';

const PARTY_ID = '0b7c1e2a-3d4f-4a5b-8c6d-7e8f9a0b1c2d';

/**
 * Titular fiscal falso (o `FiscalPartyService` lê o titular no control plane). O CNPJ vem de uma função, para o teste controlar a "empresa escolhida"
 * como o titular escolhido (ex.: `() => db.settings?.cnpj ?? null`). `bindDocument` e `select` trocam o CNPJ devolvido.
 */
export function fakeParty(cnpj: () => string | null, legalName = 'OFICINA TESTE LTDA') {
  let bound: string | null = null;
  const current = async (): Promise<FiscalParty | null> => {
    const c = bound ?? cnpj();
    return c ? { partyId: PARTY_ID, cnpj: c, legalName, tradeName: null, status: 'active' } : null;
  };
  const fake = {
    current,
    require: async () => {
      const p = await current();
      if (!p) throw new Error('fiscal_party_required');
      return p;
    },
    bindDocument: async (doc: string) => {
      bound = doc;
      return (await current())!;
    },
    select: async () => (await current())!,
    options: async () => [],
    invalidate: () => undefined,
  };
  return fake as typeof fake & FiscalPartyService;
}
