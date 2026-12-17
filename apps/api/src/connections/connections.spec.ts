import { ConnectionsError } from '@max-gateway/connections-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERMISSIONS } from '../auth/permissions.catalog.js';
import { REQUIRED_PERMISSION } from '../auth/permissions.js';
import type { ConnectionsPageConfig } from './connections.config.js';
import { callerOf, ConnectionsController, toHttpException } from './connections.controller.js';
import { buildConnectionsPage } from './connections.module.js';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RETURN = 'https://app.test/configuracoes/conexoes';
const req = { principal: { tenantId: ORG }, headers: { authorization: 'Bearer pessoa' } };
const WHO = { orgId: ORG, token: 'pessoa' };

describe('ConnectionsController', () => {
  const m = {
    catalog: vi.fn(),
    accounts: vi.fn(),
    apps: vi.fn(),
    conditions: vi.fn(),
    connect: vi.fn(),
    reauthorize: vi.fn(),
    sendCredential: vi.fn(),
    revoke: vi.fn(),
    uses: vi.fn(),
    enableUse: vi.fn(),
    declineUse: vi.fn(),
    createApp: vi.fn(),
    rotateAppSecret: vi.fn(),
    ensureReturnUrl: vi.fn(),
    proofRequests: vi.fn(),
    acceptProofRequest: vi.fn(),
    declineProofRequest: vi.fn(),
    revokeProofRequest: vi.fn(),
  };
  const controller = (page: unknown = { management: m, config: { returnUrl: RETURN } }) => new ConnectionsController(page as never);
  beforeEach(() => {
    Object.values(m).forEach((f) => f.mockReset().mockResolvedValue({}));
    m.catalog.mockResolvedValue({ catalog: { categories: [], items: [], authorizationOutcomes: {} }, etag: null });
    m.accounts.mockResolvedValue([{ id: ACC, state: 'active' }, { id: 'x', state: 'revoked' }]);
    m.apps.mockResolvedValue([]);
    m.conditions.mockResolvedValue([]);
    m.proofRequests.mockResolvedValue([]);
  });

  it('a oficina vem do Principal e o token é o da pessoa', async () => {
    const out = await controller().overview(req);
    expect(m.catalog).toHaveBeenCalledWith(WHO);
    expect(out).toMatchObject({ enabled: true, accounts: [{ id: ACC, state: 'active' }] });
    expect(() => callerOf({ principal: {}, headers: req.headers })).toThrow();
    expect(() => callerOf({ principal: req.principal, headers: {} })).toThrow();
  });

  it('sem configuração: a visão diz desligado e as ações recusam com 503', async () => {
    expect(await controller(null).overview(req)).toMatchObject({ enabled: false, items: [] });
    await expect(controller(null).uses(ACC, req)).rejects.toMatchObject({ status: 503 });
    expect(buildConnectionsPage({ enabled: false } as ConnectionsPageConfig)).toBeNull();
  });

  it('conectar exige nome e ao menos um uso; cadastra o retorno antes de autorizar', async () => {
    await controller().connect({ connector: 'olx', label: ' Oficina ', uses: ['marketplace-connections'] }, req);
    expect(m.ensureReturnUrl).toHaveBeenCalledWith(WHO, RETURN);
    expect(m.connect).toHaveBeenCalledWith(WHO, { connector: 'olx', label: 'Oficina', uses: ['marketplace-connections'], returnUrl: RETURN });
    for (const body of [{ connector: 'olx', label: 'x', uses: [] }, { connector: 'olx', label: '', uses: ['a1'] }, { connector: '../x', label: 'x', uses: ['a1'] }, { connector: 'olx', label: 'x', uses: ['a1'], extra: 1 }]) {
      expect(() => controller().connect(body, req)).toThrow();
    }
  });

  it('ações sobre a conta levam a versão; campos de credencial só texto', async () => {
    await controller().reauthorize(ACC, { version: 3 }, req);
    expect(m.reauthorize).toHaveBeenCalledWith(WHO, ACC, 3, RETURN);
    await controller().revoke(ACC, '2', req);
    expect(m.revoke).toHaveBeenCalledWith(WHO, ACC, 2);
    await controller().sendCredential(ACC, { version: 1, fields: { apiKey: ' k ' } }, req);
    expect(m.sendCredential).toHaveBeenCalledWith(WHO, ACC, 1, { apiKey: 'k' });
    expect(() => controller().revoke(ACC, 'x', req)).toThrow();
    expect(() => controller().sendCredential(ACC, { version: 1, fields: { apiKey: 1 } }, req)).toThrow();
  });

  it('usos e app da oficina', async () => {
    await controller().enableUse(ACC, { use: 'marketplace-connections' }, req);
    expect(m.enableUse).toHaveBeenCalledWith(WHO, ACC, 'marketplace-connections');
    await controller().declineUse(ACC, 'marketplace-connections', req);
    expect(m.declineUse).toHaveBeenCalledWith(WHO, ACC, 'marketplace-connections');
    m.apps.mockResolvedValue([{ id: 'a1', connector: 'olx', source: 'organization', status: 'active', version: 2 }]);
    await controller().saveApp('olx', { fields: { clientId: '1', clientSecret: 's' } }, req);
    expect(m.rotateAppSecret).toHaveBeenCalledWith(WHO, 'a1', 2, { clientId: '1', clientSecret: 's' });
    m.apps.mockResolvedValue([]);
    await controller().saveApp('olx', { fields: { clientId: '1', clientSecret: 's' } }, req);
    expect(m.createApp).toHaveBeenCalledWith(WHO, expect.objectContaining({ connector: 'olx' }));
  });

  it('pedido de prova (§4.3.1): a visão traz os pedidos; ceder com app existente ou novo e prazo, recusar e revogar, com o token da pessoa', async () => {
    const G = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const APP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    m.proofRequests.mockResolvedValue([{ id: G, state: 'requested' }]);
    expect((await controller().overview(req)).proofRequests).toEqual([{ id: G, state: 'requested' }]);
    await controller().acceptProof(G, { appId: APP, days: 7 }, req);
    expect(m.acceptProofRequest).toHaveBeenLastCalledWith(WHO, G, { appId: APP, days: 7 });
    await controller().acceptProof(G, { fields: { clientId: ' 1 ', clientSecret: 's' }, label: 'Oficina' }, req);
    expect(m.acceptProofRequest).toHaveBeenLastCalledWith(WHO, G, { app: { label: 'Oficina', fields: { clientId: '1', clientSecret: 's' } } });
    expect(() => controller().acceptProof(G, {}, req)).toThrow();
    expect(() => controller().acceptProof(G, { appId: APP, fields: { a: 'b' } }, req)).toThrow();
    expect(() => controller().acceptProof(G, { appId: APP, days: 31 }, req)).toThrow();
    await controller().declineProof(G, req);
    expect(m.declineProofRequest).toHaveBeenCalledWith(WHO, G);
    await controller().revokeProof(G, req);
    expect(m.revokeProofRequest).toHaveBeenCalledWith(WHO, G);
  });

  it('erro do serviço: recusa de regra leva a mensagem; o resto vira 503', () => {
    expect(toHttpException(new ConnectionsError(422, 'x', 'mensagem')).getStatus()).toBe(422);
    expect(toHttpException(new ConnectionsError(404, 'x', 'm')).getResponse()).toMatchObject({ message: 'Não encontrado.' });
    expect(toHttpException(new ConnectionsError(500, 'x', 'm')).getStatus()).toBe(503);
    expect(toHttpException(new Error('rede')).getStatus()).toBe(503);
  });

  it('nenhuma rota tem permissão do Fixer: quem decide é o connections, pelo token da pessoa', () => {
    const proto = ConnectionsController.prototype as unknown as Record<string, object>;
    const names = Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor' && typeof proto[n] === 'function');
    expect(names.length).toBeGreaterThanOrEqual(9);
    expect(names.map((n) => Reflect.getMetadata(REQUIRED_PERMISSION, proto[n]!)).filter(Boolean)).toEqual([]);
    expect(PERMISSIONS.some((p) => p.key.startsWith('connections.'))).toBe(false);
  });
});
