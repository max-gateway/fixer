import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const token = (sub: string, organization?: string[]) =>
  `h.${Buffer.from(JSON.stringify({ sub, ...(organization ? { organization } : {}) })).toString('base64url')}.s`;
let current = token('u-1');

vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), cache: <T>(fn: T) => fn }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/auth', () => ({ getAccessToken: async () => current }));

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let n = 0;

describe('getOrgContext: o Keycloak só autentica, o acesso vem da API', () => {
  beforeEach(() => {
    current = token(`u-${++n}`); // usuário novo a cada caso (o memo é por usuário)
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a API respondeu sem oficinas: SEM ACESSO', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ organizations: [] }), { status: 200 }));
    const { getOrgContext } = await import('./org-server');
    expect(await getOrgContext()).toMatchObject({ orgs: [], noAccess: true, active: null });
  });

  it('a API respondeu com uma oficina: entra nela', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ organizations: [{ id: ORG, name: 'Oficina', slug: null }] }), { status: 200 }));
    const { getOrgContext } = await import('./org-server');
    expect(await getOrgContext()).toMatchObject({ orgs: [ORG], noAccess: false, active: ORG });
  });

  it('API fora do ar: não conclui "sem acesso" (o claim do token é só pista para o seletor)', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('fora');
    });
    const { getOrgContext } = await import('./org-server');
    expect(await getOrgContext()).toMatchObject({ orgs: [], noAccess: false });
    current = token(`u-${++n}`, [ORG]);
    expect(await getOrgContext()).toMatchObject({ orgs: [ORG], noAccess: false });
  });

  it('API recusou (5xx): também não conclui "sem acesso"', async () => {
    vi.stubGlobal('fetch', async () => new Response('erro', { status: 503 }));
    const { getOrgContext } = await import('./org-server');
    expect((await getOrgContext()).noAccess).toBe(false);
  });
});
