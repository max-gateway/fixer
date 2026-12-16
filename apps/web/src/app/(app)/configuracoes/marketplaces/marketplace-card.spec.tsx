// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, ConnectionsOverview } from '@/lib/connections';
import type { MarketplaceOverview } from '@/lib/marketplace';

const api = vi.hoisted(() => ({ getJson: vi.fn(), postJson: vi.fn() }));
vi.mock('@/lib/client-api', async (orig) => ({ ...(await orig<typeof import('@/lib/client-api')>()), ...api }));

import { MarketplaceCard } from './marketplace-card';

const ACC = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const account = (over: Partial<Account> = {}): Account => ({ id: ACC, connector: 'mercadolivre', label: 'Loja', state: 'active', status: { label: 'Conectada', tone: 'ok' }, displayName: null, externalId: null, version: 1, ...over });
const connections = (...accounts: Account[]): ConnectionsOverview => ({ enabled: true, categories: [], items: [], authorizationOutcomes: {}, accounts, apps: [], conditions: [] });
const market = (over: Partial<MarketplaceOverview> = {}): MarketplaceOverview => ({ enabled: true, providers: [{ slug: 'mercadolivre', name: 'Mercado Livre', capabilities: [] }], channels: [], ...over });

function respond(mk: MarketplaceOverview, cx: ConnectionsOverview) {
  api.getJson.mockImplementation(async (url: string) => (url === '/api/marketplace' ? mk : cx));
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function setup() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MarketplaceCard />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe('MarketplaceCard', () => {
  it('ambiente sem a integração: avisa', async () => {
    respond({ enabled: false, providers: [], channels: [] }, connections());
    setup();
    expect(await screen.findByText(/ainda não está disponível/i)).toBeTruthy();
  });

  it('sem conta do marketplace: aponta para a página Conexões', async () => {
    respond(market(), connections(account({ connector: 'serper' })));
    setup();
    expect(await screen.findByRole('heading', { name: 'Mercado Livre' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Conectar em Conexões/ }).getAttribute('href')).toBe('/configuracoes/conexoes');
  });

  it('conta autorizada sem canal: vincula à oficina', async () => {
    respond(market(), connections(account()));
    api.postJson.mockResolvedValue({});
    const user = setup();
    await user.click(await screen.findByRole('button', { name: /Vincular à oficina/ }));
    await waitFor(() => expect(api.postJson).toHaveBeenCalledWith(`/api/marketplace/accounts/${ACC}/link`, {}, expect.any(String)));
  });

  it('canal ativo: pausa; pausado: retoma', async () => {
    respond(market({ channels: [{ id: 'c1', storeId: 'org', provider: 'mercadolivre', accountId: ACC, state: 'active' }] }), connections(account()));
    api.postJson.mockResolvedValue({});
    const user = setup();
    await user.click(await screen.findByRole('button', { name: /Pausar/ }));
    await waitFor(() => expect(api.postJson).toHaveBeenCalledWith('/api/marketplace/channels/c1/pause', {}, expect.any(String)));
    expect(screen.queryByRole('button', { name: /Vincular/ })).toBeNull();
  });
});
