import { HttpException } from '@nestjs/common';
import { ServiceError } from '@max-gateway/marketplace-accounts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERMISSIONS } from '../auth/permissions.catalog.js';
import { REQUIRED_PERMISSION } from '../auth/permissions.js';
import { ConnectionsConfig, MarketplaceConfig } from './marketplace.config.js';
import { MarketplaceController } from './marketplace.controller.js';
import { serviceToken, toHttpException } from './marketplace.http.js';
import { buildMarketplaceAccounts, MarketplaceService } from './marketplace.service.js';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// As regras de contas, apps, retorno do OAuth e canal são do pacote `@max-gateway/marketplace-accounts` (testadas lá). Aqui: o que é do Fixer.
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

describe('ligação ao pacote', () => {
  const on = { enabled: true, baseUrl: 'https://x.test', tokenUrl: 'https://kc.test/token', clientId: 'c', clientSecret: 's', timeoutMs: 1000, returnUrl: 'https://app.test/r' } as never;
  const off = { enabled: false } as never;

  it('sem configuração de um dos dois serviços não há pacote (a tela diz "desligado" e as ações recusam com 503)', async () => {
    expect(buildMarketplaceAccounts(off, on as unknown as ConnectionsConfig)).toBeNull();
    expect(buildMarketplaceAccounts(on as unknown as MarketplaceConfig, off)).toBeNull();
    expect(buildMarketplaceAccounts(on as unknown as MarketplaceConfig, on as unknown as ConnectionsConfig)).not.toBeNull();
    const service = new MarketplaceService(null);
    expect(await service.overview(ORG)).toEqual({ enabled: false, providers: [], families: [], authorizationOutcomes: {} });
    await expect(service.connect(ORG, 'mercadolivre', 'Loja')).rejects.toMatchObject({ status: 503 });
  });
});

describe('MarketplaceService', () => {
  const a = { overview: vi.fn(), connect: vi.fn(), registerApp: vi.fn(), reauthorize: vi.fn(), link: vi.fn(), revoke: vi.fn(), pauseChannel: vi.fn(), resumeChannel: vi.fn() };
  const service = () => new MarketplaceService(a as never);
  beforeEach(() => Object.values(a).forEach((f) => f.mockReset().mockResolvedValue({})));

  it('a visão é a do pacote, marcada como ligada; a organização é a da oficina', async () => {
    a.overview.mockResolvedValue({ providers: [{ slug: 'mercadolivre' }], families: [], authorizationOutcomes: {} });
    expect(await service().overview(ORG)).toEqual({ enabled: true, providers: [{ slug: 'mercadolivre' }], families: [], authorizationOutcomes: {} });
    expect(a.overview).toHaveBeenCalledWith(ORG);
  });

  it('as ações vão ao pacote com a organização; vincular usa a própria organização como loja (o Fixer não tem lojas)', async () => {
    await service().connect(ORG, 'shopee', 'Loja', { clientId: '1', clientSecret: 's' });
    expect(a.connect).toHaveBeenCalledWith(ORG, 'shopee', 'Loja', { clientId: '1', clientSecret: 's' });
    await service().link(ORG, ACC);
    expect(a.link).toHaveBeenCalledWith(ORG, ACC);
    await service().reauthorize(ORG, ACC);
    await service().revoke(ORG, ACC);
    await service().registerApp(ORG, 'shopee', 'c', 's');
    expect(a.reauthorize).toHaveBeenCalledWith(ORG, ACC);
    expect(a.revoke).toHaveBeenCalledWith(ORG, ACC);
    expect(a.registerApp).toHaveBeenCalledWith(ORG, 'shopee', 'c', 's');
  });

  it('pausar e retomar são do canal', async () => {
    await service().setConnectionState(ORG, 'c1', 'pause');
    await service().setConnectionState(ORG, 'c1', 'resume');
    expect(a.pauseChannel).toHaveBeenCalledWith(ORG, 'c1');
    expect(a.resumeChannel).toHaveBeenCalledWith(ORG, 'c1');
  });

  it('recusa do serviço (403) chega à pessoa; falha de rede vira 503 sem vazar detalhe; 404 não diz mais que "não encontrado"', async () => {
    a.revoke.mockRejectedValueOnce(new ServiceError(403, 'forbidden', 'o plano não inclui app próprio'));
    await expect(service().revoke(ORG, ACC)).rejects.toMatchObject({ status: 403 });
    a.revoke.mockRejectedValueOnce(new Error('ECONNREFUSED 10.0.0.5:3600'));
    const err = (await service().revoke(ORG, ACC).catch((e: unknown) => e)) as HttpException;
    expect(err.getStatus()).toBe(503);
    expect(JSON.stringify(err.getResponse())).not.toContain('10.0.0.5');
    expect(toHttpException(new ServiceError(404, 'not_found', 'conta x da org y')).getResponse()).toEqual({ message: 'Não encontrado.' });
  });
});

describe('MarketplaceController', () => {
  const service = { overview: vi.fn(), connect: vi.fn(), registerApp: vi.fn(), reauthorize: vi.fn(), link: vi.fn(), revoke: vi.fn(), setConnectionState: vi.fn() };
  const limits = { assertFeature: vi.fn() };
  const controller = new MarketplaceController(service as never, limits as never);
  const req = { principal: { tenantId: ORG } };
  beforeEach(() => {
    Object.values(service).forEach((f) => f.mockReset().mockResolvedValue({}));
    limits.assertFeature.mockReset().mockResolvedValue(undefined);
  });

  it('conectar: o marketplace vem da rota (validado), a organização do Principal; o direito do plano é conferido POR marketplace', async () => {
    await controller.connect('shopee', { label: '  Loja  ' }, req);
    expect(limits.assertFeature).toHaveBeenCalledWith('connections.connector.shopee');
    expect(service.connect).toHaveBeenCalledWith(ORG, 'shopee', 'Loja', undefined);
    await controller.connect('mercadolivre', { label: 'Loja', clientId: '1', clientSecret: 's' }, req);
    expect(service.connect).toHaveBeenLastCalledWith(ORG, 'mercadolivre', 'Loja', { clientId: '1', clientSecret: 's' });
  });

  it.each([
    ['nome vazio', 'shopee', { label: '' }, /nome/i],
    ['credencial pela metade', 'shopee', { label: 'x', clientId: '1' }, /juntos/],
    ['campo extra (a organização nunca vem do corpo)', 'shopee', { label: 'x', orgId: 'outra' }, /./],
    ['marketplace malformado', '../etc', { label: 'x' }, /Marketplace inválido/],
  ])('400 e nada é chamado: %s', async (_n, provider, body, message) => {
    await expect(controller.connect(provider, body, req)).rejects.toMatchObject({ status: 400 });
    await expect(controller.connect(provider, body, req)).rejects.toThrow(message);
    expect(service.connect).not.toHaveBeenCalled();
  });

  it('plano que desliga o marketplace (402) barra antes de falar com o serviço', async () => {
    limits.assertFeature.mockRejectedValue(new HttpException({ error: 'feature_not_in_plan' }, 402));
    await expect(controller.connect('shopee', { label: 'x' }, req)).rejects.toMatchObject({ status: 402 });
    await expect(controller.registerApp('shopee', { clientId: '1', clientSecret: 's' }, req)).rejects.toMatchObject({ status: 402 });
    expect(service.connect).not.toHaveBeenCalled();
    expect(service.registerApp).not.toHaveBeenCalled();
  });

  it('o app: Client ID e Secret são obrigatórios, nada volta na resposta e campo extra é recusado', async () => {
    expect(await controller.registerApp('mercadolivre', { clientId: ' 123 ', clientSecret: 'abc' }, req)).toBeUndefined();
    expect(service.registerApp).toHaveBeenCalledWith(ORG, 'mercadolivre', '123', 'abc');
    await expect(controller.registerApp('mercadolivre', { clientId: '', clientSecret: 'abc' }, req)).rejects.toThrow(/Client ID/);
    await expect(controller.registerApp('mercadolivre', { clientId: '1', clientSecret: 'a', extra: 1 }, req)).rejects.toThrow();
  });

  it('toda rota exige permissão que existe no catálogo; ler é uma, mudar é outra', () => {
    const keys = new Set(PERMISSIONS.map((p) => p.key));
    const proto = MarketplaceController.prototype as unknown as Record<string, object>;
    const required = Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor').map((n) => Reflect.getMetadata(REQUIRED_PERMISSION, proto[n]!));
    expect(required.every((k) => keys.has(k))).toBe(true);
    expect(required.filter((k) => k === 'marketplace.read')).toHaveLength(1);
    expect(required.filter((k) => k === 'marketplace.manage')).toHaveLength(7);
  });
});
