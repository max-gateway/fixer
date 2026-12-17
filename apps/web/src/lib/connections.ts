// Página Conexões da oficina: o catálogo de conectores do `connections` da plataforma, como a API do Fixer o devolve. Nunca token nem segredo.
// NADA aqui conhece um conector pelo nome: a lista, as categorias, os usos, o passo a passo e o texto da volta do OAuth vêm do serviço.

export type Purpose = { key: string; label: string; effect: 'read' | 'write' };
export type Use = { consumer: string; consumerLabel: string; description: string; purposes: Purpose[]; version: number };
export type Field = { key: string; label: string; secret: boolean; required?: boolean; hint?: string };
export type Presentation = { name: string; description?: string; portalUrl?: string; portalName?: string; steps?: string[]; permissions?: string; icon: string | null };
type ConnectorBase = { slug: string; version: number; category: string; state: 'published' | 'paused'; presentation: Presentation; uses: Use[] };
export type Connector =
  | (ConnectorBase & { method: 'oauth2_code'; appMode: 'platform' | 'organization' | 'either'; platformApp: boolean; appFields: Field[]; redirectUri: string })
  | (ConnectorBase & { method: 'supplied'; credentialFields: Field[] });
export type Category = { key: string; label: string; description: string; order: number; icon: string | null };
export type AccountStatus = { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; hint?: string };
export type Account = { id: string; connector: string; label: string; state: string; status: AccountStatus; displayName: string | null; externalId: string | null; version: number };
export type App = { id: string; connector: string; label: string; source: 'organization' | 'platform'; status: string; version: number };
export type Condition = { key: string; title: string; reason: string; state: 'open' | 'resolved'; refs: Record<string, string> };
/** Pedido da plataforma para a oficina ceder um app para provar um conector (spec connections §4.3.1). */
export type ProofRequest = {
  id: string;
  connector: string;
  state: 'requested' | 'granted' | 'declined' | 'cancelled' | 'revoked';
  expired: boolean;
  note: string | null;
  expiresAt: string;
  appId: string | null;
  appFields?: Field[] | null;
  redirectUri?: string | null;
};
export type AuthorizationOutcomes = Record<string, { kind: 'ok' | 'error'; message: string }>;
export type ConnectionsOverview = {
  enabled: boolean;
  categories: Category[];
  items: Connector[];
  authorizationOutcomes: AuthorizationOutcomes;
  accounts: Account[];
  apps: App[];
  conditions: Condition[];
  proofRequests?: ProofRequest[];
};
export type UseStatus = 'on' | 'off' | 'available' | 'upgrade_available';
export type AccountUses = { accountId: string; connector: string; items: (Use & { status: UseStatus })[] };
export type Started = { accountId: string; authorizeUrl?: string };

export const CONNECTIONS_URL = '/api/connections';

/** Conectores por categoria, na ordem do serviço; categoria que ele não nomeia entra no fim, com a própria chave como nome. */
export function groupByCategory(items: Connector[], categories: Category[]): { category: Category; connectors: Connector[] }[] {
  const known = new Map(categories.map((c) => [c.key, c]));
  const groups = new Map<string, Connector[]>();
  for (const i of items) groups.set(i.category, [...(groups.get(i.category) ?? []), i]);
  const order = (key: string) => known.get(key)?.order ?? Number.MAX_SAFE_INTEGER;
  return [...groups.entries()]
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
    .map(([key, list]) => ({
      category: known.get(key) ?? { key, label: key, description: '', order: order(key), icon: null },
      connectors: [...list].sort((a, b) => a.presentation.name.localeCompare(b.presentation.name)),
    }));
}

export type AppChoice = { kind: 'platform' | 'own' | 'new'; appId?: string; label: string };

/** Como a oficina conecta um conector OAuth (modo de app do conector). Vazio = ainda não dá para conectar (o app compartilhado não está pronto). */
export function appChoices(c: Connector, apps: App[]): AppChoice[] {
  if (c.method !== 'oauth2_code') return [];
  const out: AppChoice[] = [];
  if (c.appMode !== 'organization' && c.platformApp) out.push({ kind: 'platform', label: 'App da plataforma' });
  if (c.appMode !== 'platform') {
    for (const a of apps.filter((x) => x.connector === c.slug && x.source === 'organization' && x.status === 'active')) out.push({ kind: 'own', appId: a.id, label: `App da oficina: ${a.label}` });
    out.push({ kind: 'new', label: 'Cadastrar o app da oficina' });
  }
  return out;
}

/** Resultado da volta do OAuth (`?status=&reason=`): só o código viaja na URL; a mensagem vem do serviço. */
export function returnOutcome(params: URLSearchParams, outcomes: AuthorizationOutcomes): { kind: 'ok' | 'error'; message: string } | null {
  const status = params.get('status');
  if (!status) return null;
  const known = status === 'error' ? params.get('reason') : status;
  return (known && outcomes[known]) || outcomes.error || { kind: 'error', message: 'Não foi possível concluir a autorização.' };
}

/** Pendências abertas que citam a conta. */
export const conditionsOf = (conditions: Condition[], accountId: string) => conditions.filter((c) => c.state !== 'resolved' && Object.values(c.refs ?? {}).includes(accountId));

export type OpenProofRequest = ProofRequest & { connectorName: string; ownApps: App[]; grantedApp: App | null };

/**
 * Pedidos de prova que pedem ação agora: os pedidos ainda no prazo (ceder ou recusar) e as cessões vivas (revogar). Vencido e encerrado saem: o serviço lê o
 * prazo, não varre. O nome do conector vem do catálogo quando ele está lá (um conector novo só tem o identificador).
 */
export function openProofRequests(requests: ProofRequest[] | undefined, items: Connector[], apps: App[], now = Date.now()): OpenProofRequest[] {
  const names = new Map(items.map((i) => [i.slug, i.presentation.name]));
  return (requests ?? [])
    .filter((r) => (r.state === 'requested' || r.state === 'granted') && !r.expired && new Date(r.expiresAt).getTime() > now)
    .map((r) => ({
      ...r,
      connectorName: names.get(r.connector) ?? r.connector,
      ownApps: apps.filter((a) => a.connector === r.connector && a.source === 'organization' && a.status === 'active'),
      grantedApp: r.appId ? (apps.find((a) => a.id === r.appId) ?? null) : null,
    }));
}
