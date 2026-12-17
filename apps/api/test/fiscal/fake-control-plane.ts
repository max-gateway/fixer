import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeParty {
  id: string;
  orgId: string;
  kind: 'person' | 'company';
  document: string | null;
  name: string;
  status: 'active' | 'inactive';
}

/**
 * Control plane falso, só com a API de titulares que o Fixer usa (`GET|POST /v1/orgs/{org}/parties`, `GET /v1/orgs/{org}/parties/{id}`), no mesmo
 * contrato do real: titular de outra conta é 404 e documento repetido em qualquer conta é `409 document_in_use`. Para testes de ponta a ponta do
 * `FiscalPartyService` (o cliente de verdade, pelo HTTP de verdade).
 */
export async function startFakeControlPlane(apiKey = 'cp_test_product') {
  const parties: FakeParty[] = [];
  const view = (p: FakeParty) => ({ ...p, tradeName: null, address: null, billing: false, version: 1, createdAt: new Date(0).toISOString(), inactivatedAt: null });
  const server: Server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers['x-api-key'] !== apiKey) return send(401, { error: { code: 'unauthorized', message: 'chave' } });
    const url = new URL(req.url ?? '/', 'http://cp');
    const m = url.pathname.match(/^\/v1\/orgs\/([^/]+)\/parties(?:\/([^/]+))?$/);
    if (!m) return send(404, { error: { code: 'not_found', message: 'rota' } });
    const [, orgId, partyId] = m;
    if (req.method === 'GET' && partyId) {
      const p = parties.find((x) => x.orgId === orgId && x.id === partyId);
      return p ? send(200, view(p)) : send(404, { error: { code: 'party_not_found', message: 'Titular inexistente' } });
    }
    if (req.method === 'GET') {
      const status = url.searchParams.get('status');
      return send(200, { parties: parties.filter((x) => x.orgId === orgId && (!status || x.status === status)).map(view) });
    }
    if (req.method === 'POST' && !partyId) {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const b = JSON.parse(raw) as { kind: 'person' | 'company'; document: string; name: string };
        const document = b.document.replace(/[^0-9A-Z]/gi, '').toUpperCase();
        if (parties.some((x) => x.document === document)) return send(409, { error: { code: 'document_in_use', message: 'Este documento já é titular de uma conta' } });
        const p: FakeParty = { id: randomUUID(), orgId: orgId!, kind: b.kind, document, name: b.name, status: 'active' };
        parties.push(p);
        send(201, view(p));
      });
      return;
    }
    send(405, { error: { code: 'method_not_allowed', message: req.method } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    apiKey,
    parties,
    add(p: Omit<FakeParty, 'id' | 'status'> & { status?: FakeParty['status'] }): FakeParty {
      const row = { id: randomUUID(), status: 'active' as const, ...p };
      parties.push(row);
      return row;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
