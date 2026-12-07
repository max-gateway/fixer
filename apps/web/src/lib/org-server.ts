import { cookies } from 'next/headers';
import { cache } from 'react';
import { getAccessToken } from '@/auth';
import { isUuid, ORG_COOKIE, orgIdsFromToken, pickActiveOrg, type ActiveOrg } from './org';

export type OrgSummary = { id: string; name: string | null; slug: string | null };

const apiUrl = () => process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

const TTL_MS = 30_000;
type Loaded = { list: OrgSummary[]; fromApi: boolean };
const memo = new Map<string, { at: number; list: OrgSummary[] }>();
const subOf = (token: string): string | null => {
  try {
    return (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
};

/**
 * Oficinas em que o usuário ENTRA, perguntando à API (acesso calculado pelo control plane + licença). O Keycloak só autentica: estar logado não
 * diz nada sobre acesso ao Fixer. `fromApi` diz se a resposta é a da API (então lista vazia = SEM ACESSO) ou o recurso de quando a API está fora
 * (o claim do token, só para o seletor; nunca concede nada). Memoizado por usuário por 30 s (e por requisição, via `cache`).
 */
const loadOrganizations = cache(async (): Promise<Loaded> => {
  const token = await getAccessToken();
  if (!token) return { list: [], fromApi: false };
  const sub = subOf(token);
  const hit = sub ? memo.get(sub) : undefined;
  if (hit && Date.now() - hit.at < TTL_MS) return { list: hit.list, fromApi: true };
  try {
    const res = await fetch(`${apiUrl()}/me/organizations`, { cache: 'no-store', headers: { authorization: `Bearer ${token}` } });
    if (res.ok) {
      const list = ((await res.json()) as { organizations: OrgSummary[] }).organizations;
      if (sub) memo.set(sub, { at: Date.now(), list });
      return { list, fromApi: true };
    }
  } catch {
    // API indisponível: o seletor ainda funciona com o que o token traz
  }
  // Só para o seletor: o claim é uma pista e nunca concede nada. A API confere a participação a cada chamada (404 se não for da pessoa).
  return { list: orgIdsFromToken(token).map((id) => ({ id, name: null, slug: null })), fromApi: false };
});

/** Oficinas do usuário (ver `loadOrganizations`). */
export const listOrganizations = async (): Promise<OrgSummary[]> => (await loadOrganizations()).list;

/**
 * Oficinas do usuário e qual está ativa (o cookie só vale se a oficina ainda for dele: um id adulterado não passa). `noAccess`: a API respondeu e a
 * pessoa autenticou mas não entra em nenhuma oficina (sem papel no Fixer, conta sem licença, membro desativado): a interface mostra "sem acesso".
 */
export async function getOrgContext(): Promise<ActiveOrg & { orgs: string[]; noAccess: boolean }> {
  const { list, fromApi } = await loadOrganizations();
  const orgs = list.map((o) => o.id);
  const saved = (await cookies()).get(ORG_COOKIE)?.value;
  return { orgs, noAccess: fromApi && orgs.length === 0, ...pickActiveOrg(orgs, saved) };
}

/**
 * Cabeçalho para as chamadas à API. Com a escolha já gravada no cookie, é só repassá-la (a API confere contra o usuário a cada
 * chamada, então não há consulta extra); sem cookie, usa a única oficina do usuário, ou nada (legado / ainda sem escolha).
 */
export async function orgHeader(): Promise<Record<string, string>> {
  const saved = (await cookies()).get(ORG_COOKIE)?.value;
  if (isUuid(saved)) return { 'x-org-id': saved.toLowerCase() };
  const { active } = await getOrgContext();
  return active ? { 'x-org-id': active } : {};
}

/** Nome para exibir: razão social, depois o slug, depois o início do id. */
export const orgLabel = (o: OrgSummary) => o.name ?? o.slug ?? `Oficina ${o.id.slice(0, 8)}`;
