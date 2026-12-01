import { HttpException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERMISSIONS } from '../auth/permissions.catalog.js';
import { REQUIRED_PERMISSION } from '../auth/permissions.js';
import { ConnectionsClient, MarketplaceClient, MarketplaceRequestError } from './marketplace.client.js';
import type { ConnectionsSettings, MarketplaceSettings } from './marketplace.config.js';
import { MarketplaceController } from './marketplace.controller.js';
import { MarketplaceService, statusOf } from './marketplace.service.js';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const cfg: MarketplaceSettings = { enabled: true, baseUrl: 'https://mk.test', tokenUrl: 'https://kc.test/token', clientId: 'fixer-marketplace', clientSecret: 's3', returnUrl: 'https://app.test/configuracoes/marketplaces', timeoutMs: 1000 };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('MarketplaceClient', () => {
  const http = vi.fn();
  beforeEach(() => http.mockReset());
  const token = () => json(200, { access_token: 'tk', expires_in: 300 });

  it('pede o token por client credentials, guarda em cache e manda a organização em X-Org-Id', async () => {
    http.mockResolvedValueOnce(token()).mockResolvedValue(json(200, { items: [] }));
    const client = new MarketplaceClient(cfg, http as never);
    await client.request(ORG, 'GET', '/v1/accounts');
    await client.request(ORG, 'GET', '/v1/apps');
    const tokenCalls = http.mock.calls.filter(([url]) => url === cfg.tokenUrl);
    expect(tokenCalls).toHaveLength(1);
    expect((tokenCalls[0]![1].body as URLSearchParams).get('grant_type')).toBe('client_credentials');
    const [url, init] = http.mock.calls[1]!;
    expect(url).toBe('https://mk.test/v1/accounts');
    expect(init.headers).toMatchObject({ authorization: 'Bearer tk', 'x-org-id': ORG });
  });

  it('um 401 descarta o token e repete UMA vez com outro', async () => {
    http.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(token()).mockResolvedValueOnce(json(200, { ok: 1 }));
    expect(await new MarketplaceClient(cfg, http as never).request(ORG, 'GET', '/v1/accounts')).toEqual({ ok: 1 });
  });

  it('erro do serviço vira MarketplaceRequestError com a mensagem do padrão da plataforma', async () => {
    http.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(403, { error: { code: 'forbidden', message: 'organização suspensa' } }));
    await expect(new MarketplaceClient(cfg, http as never).request(ORG, 'POST', '/v1/accounts', {})).rejects.toMatchObject({ status: 403, message: 'organização suspensa' });
  });

  it('cabeçalhos extras (If-Match) seguem na chamada', async () => {
    http.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(200, {}));
    await new MarketplaceClient(cfg, http as never).request(ORG, 'PUT', '/v1/settings', {}, { 'if-match': '"3"' });
    expect(http.mock.calls[1]![1].headers).toMatchObject({ 'if-match': '"3"' });
  });
});

describe('ConnectionsClient', () => {
  const http = vi.fn();
  beforeEach(() => http.mockReset());
  const token = () => json(200, { access_token: 'tk', expires_in: 300 });
  const ccfg: ConnectionsSettings = { enabled: true, baseUrl: 'https://cx.test', tokenUrl: 'https://kc.test/token', clientId: 'fixer-connections', clientSecret: 's4', consumer: 'marketplace-connections', timeoutMs: 1000 };

  it('escrita leva Idempotency-Key e a mesma chave se repete no retry do 401; leitura não leva', async () => {
    http.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(token()).mockResolvedValueOnce(json(200, {}));
    await new ConnectionsClient(ccfg, http as never).request(ORG, 'POST', '/v1/apps', {});
    const writes = http.mock.calls.filter(([url]) => url === 'https://cx.test/v1/apps');
    expect(writes).toHaveLength(2);
    const key = writes[0]![1].headers['idempotency-key'];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(writes[1]![1].headers['idempotency-key']).toBe(key);
    http.mockReset();
    http.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(200, {}));
    await new ConnectionsClient(ccfg, http as never).request(ORG, 'GET', '/v1/apps');
    expect(http.mock.calls[1]![1].headers['idempotency-key']).toBeUndefined();
  });
});

describe('MarketplaceService', () => {
  const mk = vi.fn();
  const cx = vi.fn();
  const client = { enabled: true, request: mk } as unknown as MarketplaceClient;
  const connections = { enabled: true, request: cx } as unknown as ConnectionsClient;
  const ccfg: ConnectionsSettings = { enabled: true, baseUrl: 'https://cx.test', tokenUrl: 'https://kc.test/token', clientId: 'fixer-connections', clientSecret: 's4', consumer: 'marketplace-connections', timeoutMs: 1000 };
  const service = () => new MarketplaceService(client, connections, cfg, ccfg);
  beforeEach(() => {
    mk.mockReset();
    cx.mockReset();
  });

  const ML = { slug: 'mercadolivre', name: 'Mercado Livre' };
  const SHOPEE = { slug: 'shopee', name: 'Shopee' };
  const guide = { portalName: 'o portal', createStep: 'Crie.', idLabel: 'ID', idHint: 'a', secretLabel: 'Segredo', secretHint: 'b', permissions: 'c' };
  const provider = (p: { slug: string; name: string }, entitled = true) => ({ ...p, entitled, capabilities: ['auth', 'listings'], credentials: guide, options: [] });
  const connector = (slug: string, entitled = true) => ({ slug, family: 'commerce', presentation: { icon: `data:image/svg+xml;base64,${slug}` }, entitled, redirectUri: `https://cx.test/v1/oauth/${slug}/callback` });
  const status = { label: 'Autorizada', tone: 'ok' as const };
  const app = (id: string, conn: string, source: 'organization' | 'platform', st = 'active', version = 1) => ({ id, connector: conn, status: st, source, version });
  const acc = (id: string, conn: string, state = 'active', health = 'ok', version = 2) => ({ id, connector: conn, label: 'Loja', state, health, displayName: 'MAX', status, token: 'segredo', version });
  const chan = (id: string, accountId: string, state = 'active') => ({ id, provider: 'mercadolivre', accountId, state });

  function serve(map: { providers?: unknown[]; connectors?: unknown[]; canBringApp?: boolean; apps?: unknown[]; accounts?: unknown[]; channels?: unknown[]; settings?: unknown }) {
    mk.mockImplementation(async (_o: string, method: string, path: string) => {
      if (method === 'GET' && path === '/v1/providers') return { items: map.providers ?? [] };
      if (method === 'GET' && path === '/v1/channels') return { items: map.channels ?? [] };
      return {};
    });
    cx.mockImplementation(async (_o: string, method: string, path: string) => {
      if (method === 'GET' && path === '/v1/connectors') return { items: map.connectors ?? [], families: [{ key: 'commerce', label: 'Marketplaces', description: 'Venda.', order: 1 }, { key: 'fiscal', label: 'Fiscal', description: 'Notas.', order: 6 }], canBringApp: map.canBringApp ?? true, authorizationOutcomes: { active: { kind: 'ok', message: 'Conta autorizada.' } } };
      if (method === 'GET' && path === '/v1/apps') return { items: map.apps ?? [] };
      if (method === 'GET' && path === '/v1/accounts') return { items: map.accounts ?? [] };
      if (method === 'GET' && path.startsWith('/v1/accounts/')) return (map.accounts ?? []).find((a) => (a as { id: string }).id === path.split('/')[3]) ?? acc(ACC, 'shopee');
      if (method === 'GET' && path === '/v1/settings') return map.settings ?? { settings: {}, version: 0 };
      if (method === 'POST' && path === '/v1/accounts') return { accountId: ACC, authorizeUrl: 'https://mp/auth' };
      return {};
    });
  }
  const sent = () => cx.mock.calls.map((c) => `${c[1]} ${c[2]}`);

  it('desligado: a visão diz "desligado", nada é chamado e as ações recusam com 503', async () => {
    const off = new MarketplaceService({ enabled: false, request: mk } as never, connections, cfg, ccfg);
    expect(await off.overview(ORG)).toEqual({ enabled: false, providers: [], families: [], authorizationOutcomes: {} });
    await expect(off.connect(ORG, 'mercadolivre', 'Loja')).rejects.toMatchObject({ status: 503 });
    const noCx = new MarketplaceService(client, { enabled: false, request: cx } as never, cfg, ccfg);
    expect((await noCx.overview(ORG)).enabled).toBe(false);
    expect(mk).not.toHaveBeenCalled();
    expect(cx).not.toHaveBeenCalled();
  });

  it('a visão junta os dois serviços: marketplaces e canais do marketplace; conectores, apps e contas do connections; sem token', async () => {
    serve({
      providers: [provider(ML), provider(SHOPEE)],
      connectors: [connector('mercadolivre'), connector('shopee')],
      canBringApp: true,
      apps: [app('p1', 'mercadolivre', 'platform')],
      accounts: [acc(ACC, 'mercadolivre'), acc('r', 'mercadolivre', 'revoked'), acc('s', 'shopee', 'reauth_required')],
      channels: [chan('c1', ACC)],
    });
    const view = await service().overview(ORG);
    expect(view.providers.map((p) => [p.slug, p.ready, p.canUseOwnApp, p.redirectUri])).toEqual([
      ['mercadolivre', true, true, 'https://cx.test/v1/oauth/mercadolivre/callback'],
      ['shopee', false, true, 'https://cx.test/v1/oauth/shopee/callback'],
    ]);
    expect(view.providers[0]!.accounts).toEqual([{ id: ACC, label: 'Loja', state: 'active', displayName: 'MAX', status: { label: 'Conectada', tone: 'ok' }, connection: { id: 'c1', state: 'active' } }]);
    expect(view.providers[0]).toMatchObject({ credentials: guide, capabilities: ['auth', 'listings'], options: [] });
    expect(view.authorizationOutcomes.active!.message).toBe('Conta autorizada.');
    // o tipo e o ícone vêm do connections; só os tipos que aparecem na lista são devolvidos, na ordem do serviço
    expect(view.providers.map((p) => [p.family, p.icon])).toEqual([['commerce', 'data:image/svg+xml;base64,mercadolivre'], ['commerce', 'data:image/svg+xml;base64,shopee']]);
    expect(view.families.map((f) => f.key)).toEqual(['commerce']);
    expect(view.providers[1]!.accounts.map((a) => [a.state, a.status])).toEqual([['reauth_required', status]]);
    expect(JSON.stringify(view)).not.toContain('segredo');
  });

  it('o texto do estado: o da conta (do connections) quando ela não está bem; o do uso (canal) quando está', () => {
    const base = acc(ACC, 'mercadolivre');
    expect(statusOf(base, undefined)).toMatchObject({ label: 'Autorizada, não vinculada', tone: 'warn' });
    expect(statusOf(base, chan('c', ACC, 'active'))).toEqual({ label: 'Conectada', tone: 'ok' });
    expect(statusOf(base, chan('c', ACC, 'paused'))).toEqual({ label: 'Pausada', tone: 'muted' });
    expect(statusOf(acc(ACC, 'mercadolivre', 'active', 'reauth_required'), chan('c', ACC))).toBe(status);
    expect(statusOf(acc(ACC, 'mercadolivre', 'pending'), undefined)).toBe(status);
  });

  it('"pronto" exige o direito e um app ativo; "app próprio" exige o direito e o plano que traz app', async () => {
    serve({ providers: [provider(ML)], connectors: [connector('mercadolivre')], apps: [] });
    expect((await service().overview(ORG)).providers[0]!.ready).toBe(false);
    serve({ providers: [provider(ML, false)], connectors: [connector('mercadolivre', false)], apps: [app('p1', 'mercadolivre', 'platform')] });
    expect((await service().overview(ORG)).providers[0]).toMatchObject({ ready: false, entitled: false, canUseOwnApp: false });
    serve({ providers: [provider(ML)], connectors: [connector('mercadolivre')], apps: [app('o1', 'mercadolivre', 'organization')], canBringApp: false });
    expect((await service().overview(ORG)).providers[0]).toMatchObject({ ready: true, canUseOwnApp: false });
  });

  it('conectar com o app da plataforma: cria a conta já concedida ao marketplace e registra a returnUrl antes', async () => {
    serve({ apps: [app('p1', 'mercadolivre', 'platform')] });
    expect(await service().connect(ORG, 'mercadolivre', 'Loja')).toEqual({ accountId: ACC, authorizeUrl: 'https://mp/auth' });
    expect(cx).toHaveBeenCalledWith(ORG, 'POST', '/v1/accounts', {
      connector: 'mercadolivre',
      appId: 'p1',
      label: 'Loja',
      consumer: 'marketplace-connections',
      purposes: ['commerce.read', 'commerce.publish'],
      returnUrl: cfg.returnUrl,
    });
    expect(sent().indexOf('PUT /v1/settings')).toBeLessThan(sent().indexOf('POST /v1/accounts'));
  });

  it('o app próprio da oficina tem preferência sobre o compartilhado', async () => {
    serve({ apps: [app('p1', 'mercadolivre', 'platform'), app('o1', 'mercadolivre', 'organization')] });
    await service().connect(ORG, 'mercadolivre', 'Loja');
    expect(cx).toHaveBeenCalledWith(ORG, 'POST', '/v1/accounts', expect.objectContaining({ appId: 'o1' }));
  });

  it('com as credenciais: cadastra o app da oficina, registra a returnUrl e inicia, nesta ordem', async () => {
    let apps: unknown[] = [];
    cx.mockImplementation(async (_o: string, method: string, path: string) => {
      if (method === 'POST' && path === '/v1/apps') {
        apps = [app('novo', 'shopee', 'organization')];
        return {};
      }
      if (method === 'GET' && path === '/v1/apps') return { items: apps };
      if (method === 'GET' && path === '/v1/settings') return { settings: {}, version: 0 };
      if (method === 'POST' && path === '/v1/accounts') return { accountId: ACC, authorizeUrl: 'https://mp/auth' };
      return {};
    });
    await service().connect(ORG, 'shopee', 'Loja', { clientId: 'cid', clientSecret: 'cs' });
    expect(sent()).toEqual(['GET /v1/apps', 'POST /v1/apps', 'GET /v1/apps', 'GET /v1/settings', 'PUT /v1/settings', 'POST /v1/accounts']);
    expect(cx).toHaveBeenCalledWith(ORG, 'POST', '/v1/apps', { connector: 'shopee', label: expect.stringMatching(/^shopee-/), fields: { clientId: 'cid', clientSecret: 'cs' } });
    expect(cx).toHaveBeenLastCalledWith(ORG, 'POST', '/v1/accounts', expect.objectContaining({ connector: 'shopee', appId: 'novo' }));
  });

  it('com credenciais e app próprio já ativo: troca o segredo dele com a versão lida (If-Match)', async () => {
    serve({ apps: [app('o1', 'mercadolivre', 'organization', 'active', 7)] });
    await service().registerApp(ORG, 'mercadolivre', 'cid2', 'cs2');
    expect(cx).toHaveBeenLastCalledWith(ORG, 'PUT', '/v1/apps/o1/secrets', { fields: { clientId: 'cid2', clientSecret: 'cs2' } }, { 'if-match': '"7"' });
  });

  it('sem nenhum app utilizável: 409 claro e nenhuma conta criada', async () => {
    serve({ apps: [] });
    await expect(service().connect(ORG, 'mercadolivre', 'Loja')).rejects.toMatchObject({ status: 409 });
    expect(sent()).not.toContain('POST /v1/accounts');
  });

  it('a returnUrl é cadastrada uma vez, preservando o resto da configuração e usando If-Match; já cadastrada não regrava', async () => {
    serve({ apps: [app('p1', 'mercadolivre', 'platform')], settings: { settings: { quota: { accountsMax: 2 }, oauth: { allowedReturnUrls: ['https://outra.test/x'] } }, version: 3 } });
    await service().connect(ORG, 'mercadolivre', 'Loja');
    expect(cx).toHaveBeenCalledWith(ORG, 'PUT', '/v1/settings', { quota: { accountsMax: 2 }, oauth: { allowedReturnUrls: ['https://outra.test/x', cfg.returnUrl] } }, { 'if-match': '"3"' });
    cx.mockClear();
    serve({ apps: [app('p1', 'mercadolivre', 'platform')], settings: { settings: { oauth: { allowedReturnUrls: [cfg.returnUrl] } }, version: 4 } });
    await service().connect(ORG, 'mercadolivre', 'Loja');
    expect(sent()).not.toContain('PUT /v1/settings');
  });

  it('reautorizar lê a versão da conta e a manda em If-Match', async () => {
    serve({ accounts: [acc(ACC, 'mercadolivre', 'active', 'reauth_required', 9)] });
    await service().reauthorize(ORG, ACC);
    expect(cx).toHaveBeenLastCalledWith(ORG, 'POST', `/v1/accounts/${ACC}:reauthorize`, { returnUrl: cfg.returnUrl }, { 'if-match': '"9"' });
  });

  it('vincular usa o conector que o connections diz ser da conta, a organização como loja, e fala com o marketplace', async () => {
    serve({ accounts: [acc(ACC, 'shopee')] });
    await service().link(ORG, ACC);
    expect(mk).toHaveBeenLastCalledWith(ORG, 'PUT', `/v1/channels/${ORG}/shopee`, { accountId: ACC });
  });

  it('revogar é no connections, com a versão lida; o canal é do marketplace, que o revoga pelo aviso', async () => {
    serve({ accounts: [acc(ACC, 'shopee', 'active', 'ok', 5)] });
    await service().revoke(ORG, ACC);
    expect(cx).toHaveBeenLastCalledWith(ORG, 'POST', `/v1/accounts/${ACC}:revoke`, {}, { 'if-match': '"5"' });
    expect(mk).not.toHaveBeenCalled();
  });

  it('pausar e retomar são do canal, no marketplace', async () => {
    serve({});
    await service().setConnectionState(ORG, 'c1', 'pause');
    expect(mk).toHaveBeenLastCalledWith(ORG, 'POST', '/v1/channels/c1/pause', {});
    expect(cx).not.toHaveBeenCalled();
  });

  it('recusa do serviço (403) chega à pessoa; falha de rede vira 503 sem vazar detalhe', async () => {
    cx.mockRejectedValueOnce(new MarketplaceRequestError(403, 'forbidden', 'o plano não inclui app próprio'));
    await expect(service().revoke(ORG, ACC)).rejects.toMatchObject({ status: 403 });
    cx.mockRejectedValueOnce(new Error('ECONNREFUSED 10.0.0.5:3600'));
    const err = (await service().revoke(ORG, ACC).catch((e: unknown) => e)) as HttpException;
    expect(err.getStatus()).toBe(503);
    expect(JSON.stringify(err.getResponse())).not.toContain('10.0.0.5');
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
    expect(limits.assertFeature).toHaveBeenCalledWith('marketplace.provider.shopee');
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
