import { HttpException } from '@nestjs/common';
import { ConnectionsError } from '@max-gateway/connections-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERMISSIONS } from '../auth/permissions.catalog.js';
import { REQUIRED_PERMISSION } from '../auth/permissions.js';
import type { MarketplaceConfig } from './marketplace.config.js';
import { MarketplaceController } from './marketplace.controller.js';
import { ServiceError, ServiceHttp, serviceToken, toHttpException } from './marketplace.http.js';
import { buildMarketplaceHttp, MarketplaceService } from './marketplace.service.js';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const req = { principal: { tenantId: ORG }, headers: { authorization: 'Bearer pessoa' } };
const WHO = { orgId: ORG, token: 'pessoa' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// O canal oficina → conta: a lista e os canais do `marketplace`; a conta (e o marketplace dela) do `connections`, lida com o token da pessoa.
describe('token de serviço', () => {
  const http = vi.fn();
  beforeEach(() => http.mockReset());
  const cfg = { tokenUrl: 'https://kc.test/token', clientId: 'fixer-connections', clientSecret: 's', timeoutMs: 1000 };

  it('pede por client credentials, guarda em cache, busca uma vez só em chamadas simultâneas e refaz depois de invalidar', async () => {
    http.mockImplementation(async () => json(200, { access_token: 'tk', expires_in: 300 }));
    const t = serviceToken(cfg, http as never);
    expect(await Promise.all([t.get(), t.get()])).toEqual(['tk', 'tk']);
    await t.get();
    expect(http).toHaveBeenCalledTimes(1);
    expect((http.mock.calls[0]![1].body as URLSearchParams).get('grant_type')).toBe('client_credentials');
    t.invalidate();
    await t.get();
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('recusa do Keycloak vira erro do serviço (sem vazar detalhe) e não deixa token ruim em cache', async () => {
    http.mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(200, { access_token: 'tk', expires_in: 300 }));
    const t = serviceToken(cfg, http as never);
    await expect(t.get()).rejects.toMatchObject({ status: 502 });
    expect(await t.get()).toBe('tk');
  });
});

describe('ligação ao serviço', () => {
  it('sem configuração não há cliente: a tela diz "desligado" e as ações recusam com 503', async () => {
    expect(buildMarketplaceHttp({ enabled: false } as MarketplaceConfig)).toBeNull();
    expect(buildMarketplaceHttp({ enabled: true, baseUrl: 'https://mk.test', tokenUrl: 'https://kc.test/token', clientId: 'c', clientSecret: 's', timeoutMs: 1000 } as MarketplaceConfig)).not.toBeNull();
    const service = new MarketplaceService(null, null);
    expect(await service.overview(ORG)).toEqual({ enabled: false, providers: [], channels: [] });
    await expect(service.setChannelState(ORG, CH, 'pause')).rejects.toMatchObject({ status: 503 });
  });

  it('o cliente manda a organização, repete UMA vez no 401 com a mesma chave e traduz o erro do serviço', async () => {
    const http = vi.fn();
    const token = { get: vi.fn().mockResolvedValue('tk'), invalidate: vi.fn() };
    const mk = new ServiceHttp({ baseUrl: 'https://mk.test', token, timeoutMs: 1000, fetch: http as never });
    http.mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(200, { ok: true }));
    await mk.request(ORG, 'POST', '/v1/channels/x/pause', {});
    expect(token.invalidate).toHaveBeenCalledTimes(1);
    const [first, second] = http.mock.calls.map((c) => c[1].headers as Record<string, string>);
    expect(first!['x-org-id']).toBe(ORG);
    expect(first!['idempotency-key']).toBe(second!['idempotency-key']);
    http.mockResolvedValueOnce(json(409, { error: { code: 'conflict', message: 'já existe' } }));
    await expect(mk.request(ORG, 'GET', '/v1/channels')).rejects.toMatchObject({ status: 409, message: 'já existe' });
  });
});

describe('MarketplaceService', () => {
  const mk = { request: vi.fn() };
  const management = { account: vi.fn() };
  const service = () => new MarketplaceService(mk as never, { management, config: {} } as never);
  beforeEach(() => {
    mk.request.mockReset();
    management.account.mockReset();
  });

  it('a visão traz os marketplaces e os canais vivos da oficina', async () => {
    mk.request.mockImplementation(async (_org: string, _m: string, path: string) =>
      path === '/v1/providers'
        ? { items: [{ slug: 'mercadolivre', name: 'Mercado Livre', capabilities: ['publish'], credentials: {} }] }
        : { items: [{ id: CH, storeId: ORG, provider: 'mercadolivre', accountId: ACC, state: 'active' }, { id: 'x', storeId: ORG, provider: 'mercadolivre', accountId: 'y', state: 'revoked' }] },
    );
    const out = await service().overview(ORG);
    expect(out).toEqual({ enabled: true, providers: [{ slug: 'mercadolivre', name: 'Mercado Livre', capabilities: ['publish'] }], channels: [{ id: CH, storeId: ORG, provider: 'mercadolivre', accountId: ACC, state: 'active' }] });
  });

  it('vincular usa o marketplace da conta (do connections, com o token da pessoa) e a oficina como loja', async () => {
    management.account.mockResolvedValue({ id: ACC, connector: 'mercadolivre', state: 'active' });
    mk.request.mockResolvedValue({});
    await service().link(WHO, ACC);
    expect(management.account).toHaveBeenCalledWith(WHO, ACC);
    expect(mk.request).toHaveBeenCalledWith(ORG, 'PUT', `/v1/channels/${ORG}/mercadolivre`, { accountId: ACC });
    management.account.mockResolvedValue({ id: ACC, connector: 'mercadolivre', state: 'pending' });
    await expect(service().link(WHO, ACC)).rejects.toMatchObject({ status: 400 });
    management.account.mockRejectedValue(new ConnectionsError(404, 'not_found', 'conta'));
    await expect(service().link(WHO, ACC)).rejects.toMatchObject({ status: 404 });
  });

  it('erro: recusa de regra leva a mensagem; o resto vira 503', () => {
    expect(toHttpException(new ServiceError(409, 'conflict', 'Já vinculada')).getStatus()).toBe(409);
    expect(toHttpException(new ServiceError(500, 'x', 'y')).getStatus()).toBe(503);
    expect(toHttpException(new Error('rede')).getStatus()).toBe(503);
    expect(toHttpException(new HttpException('x', 418)).getStatus()).toBe(418);
  });
});

describe('MarketplaceController', () => {
  const svc = { overview: vi.fn(), link: vi.fn(), setChannelState: vi.fn() };
  const controller = new MarketplaceController(svc as never);
  beforeEach(() => Object.values(svc).forEach((f) => f.mockReset().mockResolvedValue({})));

  it('a organização vem do Principal; vincular leva o token da pessoa', async () => {
    await controller.overview(req);
    expect(svc.overview).toHaveBeenCalledWith(ORG);
    await controller.link(ACC, req);
    expect(svc.link).toHaveBeenCalledWith(WHO, ACC);
    await controller.pause(CH, req);
    await controller.resume(CH, req);
    expect(svc.setChannelState).toHaveBeenNthCalledWith(1, ORG, CH, 'pause');
    expect(svc.setChannelState).toHaveBeenNthCalledWith(2, ORG, CH, 'resume');
  });

  it('toda rota exige permissão que existe no catálogo; ler é uma, mudar é outra', () => {
    const keys = new Set(PERMISSIONS.map((p) => p.key));
    const proto = MarketplaceController.prototype as unknown as Record<string, object>;
    const required = Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor').map((n) => Reflect.getMetadata(REQUIRED_PERMISSION, proto[n]!));
    expect(required.every((k) => keys.has(k))).toBe(true);
    expect(required.filter((k) => k === 'marketplace.read')).toHaveLength(1);
    expect(required.filter((k) => k === 'marketplace.manage')).toHaveLength(3);
  });
});
