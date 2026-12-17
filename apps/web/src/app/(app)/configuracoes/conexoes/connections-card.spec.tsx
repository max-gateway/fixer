// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appChoices, type Connector, type ConnectionsOverview, groupByCategory, openProofRequests, returnOutcome } from '@/lib/connections';

const api = vi.hoisted(() => ({ getJson: vi.fn(), postJson: vi.fn(), putJson: vi.fn(), deleteJson: vi.fn() }));
vi.mock('@/lib/client-api', async (orig) => ({ ...(await orig<typeof import('@/lib/client-api')>()), ...api }));
const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => nav.params, usePathname: () => '/configuracoes/conexoes', useRouter: () => ({ replace: nav.replace }) }));

import { ConnectionsCard } from './connections-card';

const USE = { consumer: 'marketplace-connections', consumerLabel: 'Marketplace', description: 'Publicar anúncios e ler pedidos', purposes: [{ key: 'commerce.publish', label: 'Publicar', effect: 'write' as const }], version: 1 };
const oauth = (over: Partial<Connector> = {}): Connector =>
  ({ slug: 'olx', version: 1, category: 'commerce', state: 'published', presentation: { name: 'OLX', icon: null, steps: ['Crie o app'] }, uses: [USE], method: 'oauth2_code', appMode: 'organization', platformApp: false, appFields: [{ key: 'clientId', label: 'Client ID', secret: false }, { key: 'clientSecret', label: 'Client Secret', secret: true }], redirectUri: 'https://cx.test/v1/oauth/olx/callback', ...over }) as Connector;
const overview = (over: Partial<ConnectionsOverview> = {}): ConnectionsOverview => ({
  enabled: true,
  categories: [{ key: 'commerce', label: 'Comércio', description: '', order: 1, icon: null }],
  items: [oauth()],
  authorizationOutcomes: { active: { kind: 'ok', message: 'Conta autorizada.' }, error: { kind: 'error', message: 'Falhou.' } },
  accounts: [],
  apps: [],
  conditions: [],
  ...over,
});

describe('funções da página', () => {
  it('agrupa por categoria e oferece o app conforme o modo do conector', () => {
    expect(groupByCategory([oauth({ slug: 'b', category: 'novo' }), oauth()], overview().categories).map((g) => g.category.label)).toEqual(['Comércio', 'novo']);
    expect(appChoices(oauth({ appMode: 'platform', platformApp: true } as never), []).map((c) => c.kind)).toEqual(['platform']);
    expect(appChoices(oauth(), []).map((c) => c.kind)).toEqual(['new']);
    expect(returnOutcome(new URLSearchParams('status=active'), overview().authorizationOutcomes)?.message).toBe('Conta autorizada.');
  });

  it('pedidos de prova: só os que pedem ação, com nome do conector e apps da oficina', () => {
    const later = '2027-01-01T00:00:00Z';
    const app = { id: 'a1', connector: 'olx', label: 'meu', source: 'organization' as const, status: 'active', version: 1 };
    const out = openProofRequests(
      [
        { id: '1', connector: 'olx', state: 'requested', expired: false, note: null, expiresAt: later, appId: null },
        { id: '2', connector: 'olx', state: 'requested', expired: true, note: null, expiresAt: '2026-12-01T00:00:00Z', appId: null },
        { id: '3', connector: 'novo', state: 'granted', expired: false, note: null, expiresAt: later, appId: 'zz' },
        { id: '4', connector: 'olx', state: 'revoked', expired: false, note: null, expiresAt: later, appId: 'a1' },
      ],
      [oauth()],
      [app],
      Date.parse('2026-12-17T12:00:00Z'),
    );
    expect(out.map((r) => [r.id, r.connectorName, r.ownApps.map((a) => a.id), r.grantedApp])).toEqual([
      ['1', 'OLX', ['a1'], null],
      ['3', 'novo', [], null],
    ]);
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
  Object.defineProperty(window, 'location', { value: { ...window.location, assign: vi.fn() }, writable: true });
});
afterEach(cleanup);

function setup() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <ConnectionsCard />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe('ConnectionsCard', () => {
  it('ambiente sem a integração: avisa', async () => {
    api.getJson.mockResolvedValue(overview({ enabled: false, items: [] }));
    setup();
    expect(await screen.findByText(/ainda não está disponível/i)).toBeTruthy();
  });

  it('conectar com o app da oficina: cadastra o app, manda os usos marcados e vai ao provedor', async () => {
    api.getJson.mockResolvedValue(overview());
    api.putJson.mockResolvedValue({ id: 'app-1' });
    api.postJson.mockResolvedValue({ accountId: 'acc', authorizeUrl: 'https://olx.test/auth' });
    const user = setup();
    await user.click(await screen.findByRole('button', { name: 'Conectar OLX' }));
    await user.type(screen.getByLabelText('Nome da conta'), 'Oficina');
    await user.click(screen.getByRole('checkbox'));
    await user.type(screen.getByLabelText('Client ID'), '1');
    await user.type(screen.getByLabelText('Client Secret'), 's');
    await user.click(screen.getByRole('button', { name: /Autorizar no OLX/ }));
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith('https://olx.test/auth'));
    expect(api.putJson).toHaveBeenCalledWith('/api/connections/apps/olx', { fields: { clientId: '1', clientSecret: 's' } }, expect.any(String));
    expect(api.postJson).toHaveBeenCalledWith('/api/connections/accounts', { connector: 'olx', label: 'Oficina', uses: ['marketplace-connections'], appId: 'app-1' }, expect.any(String));
  });

  it('sem uso marcado não dá para conectar', async () => {
    api.getJson.mockResolvedValue(overview({ items: [oauth({ appMode: 'platform', platformApp: true } as never)] }));
    const user = setup();
    await user.click(await screen.findByRole('button', { name: 'Conectar OLX' }));
    await user.type(screen.getByLabelText('Nome da conta'), 'Oficina');
    expect((screen.getByRole('button', { name: /Autorizar no OLX/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('pedido de prova: cede um aplicativo novo com prazo, e a cessão viva se revoga', async () => {
    const asked = { id: 'g-1', connector: 'olx', state: 'requested' as const, expired: false, note: 'provar o conector', expiresAt: '2099-01-01T00:00:00Z', appId: null, appFields: [{ key: 'clientId', label: 'Client ID', secret: false }, { key: 'clientSecret', label: 'Client Secret', secret: true }], redirectUri: 'https://cx.test/v1/oauth/olx/callback' };
    api.getJson.mockResolvedValue(overview({ proofRequests: [asked, { ...asked, id: 'g-2', connector: 'magalu', state: 'granted', appFields: null }] }));
    api.postJson.mockResolvedValue({});
    const user = setup();
    expect((await screen.findAllByText('Recado: provar o conector')).length).toBe(2);
    await user.click(screen.getByRole('button', { name: 'Ceder o aplicativo' }));
    expect(screen.getByText('https://cx.test/v1/oauth/olx/callback')).toBeTruthy();
    await user.type(screen.getByLabelText('Client ID'), '1');
    await user.type(screen.getByLabelText('Client Secret'), 's');
    await user.selectOptions(screen.getByLabelText('Prazo da cessão'), '14');
    await user.click(screen.getByRole('button', { name: 'Ceder' }));
    await waitFor(() => expect(api.postJson).toHaveBeenCalledWith('/api/connections/proof-requests/g-1/accept', { fields: { clientId: '1', clientSecret: 's' }, days: 14 }, expect.any(String)));
    await user.click(screen.getByRole('button', { name: 'Revogar' }));
    await waitFor(() => expect(api.postJson).toHaveBeenCalledWith('/api/connections/proof-requests/g-2/revoke', {}, expect.any(String)));
  });

  it('volta do provedor: mostra o texto do serviço e limpa a URL', async () => {
    nav.params = new URLSearchParams('status=active');
    api.getJson.mockResolvedValue(overview());
    setup();
    expect(await screen.findByText('Conta autorizada.')).toBeTruthy();
    expect(nav.replace).toHaveBeenCalledWith('/configuracoes/conexoes');
  });
});
