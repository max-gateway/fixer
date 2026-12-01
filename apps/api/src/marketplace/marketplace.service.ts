import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConnectionsClient, MarketplaceClient, toHttpException } from './marketplace.client.js';
import { ACCOUNT_PURPOSES, ConnectionsConfig, MarketplaceConfig, type ConnectionsSettings, type MarketplaceSettings } from './marketplace.config.js';

/** Direito do plano (control plane) que libera um marketplace; o serviço `marketplace` confere o mesmo direito e fecha por padrão. */
export const providerFeature = (slug: string): string => `marketplace.provider.${slug}`;

/** O estado da conta em palavras, como o SERVIÇO o diz (o mesmo texto em todos os produtos). */
export interface AccountStatus {
  label: string;
  tone: 'ok' | 'warn' | 'bad' | 'muted';
  hint?: string;
}

export interface MarketplaceAccount {
  id: string;
  label: string;
  /** o estado da conta no `connections`. */
  state: string;
  displayName: string | null;
  status: AccountStatus;
  connection: { id: string; state: string } | null;
}

/** Passo a passo para criar o app do marketplace, entregue pelo serviço (o Fixer não guarda texto por marketplace). */
export interface CredentialsGuide {
  portalName: string;
  portalUrl?: string;
  createStep: string;
  idLabel: string;
  idHint: string;
  secretLabel: string;
  secretHint: string;
  permissions: string;
}

/** Particularidade da conta que o serviço declara (a tela mostra ou pede). */
export interface OptionField {
  key: string;
  label: string;
  hint?: string;
  kind: 'text' | 'uuid' | 'boolean';
  editable: boolean;
  required: boolean;
}

/** Texto de cada resultado da volta do OAuth (`?status=&reason=`), entregue pelo serviço. */
export type AuthorizationOutcomes = Record<string, { kind: 'ok' | 'error'; message: string }>;

/** Um marketplace que o serviço opera, o que a oficina pode fazer com ele e as contas dela. Nada daqui é específico de um marketplace. */
export interface MarketplaceProvider {
  slug: string;
  name: string;
  /** O tipo do conector (`commerce`…), como o `connections` o diz: a tela agrupa a lista por ele. */
  family: string;
  /** Ícone do conector (`data:` URI de SVG), ou `null` para a tela usar o da família. */
  icon: string | null;
  /** A oficina tem o direito a este marketplace. */
  entitled: boolean;
  /** Dá para autorizar uma conta já: há app compartilhado da plataforma ou a oficina já cadastrou o dela. */
  ready: boolean;
  /** A oficina pode cadastrar o app dela (assistente na tela). Sem app compartilhado, é o único caminho. */
  canUseOwnApp: boolean;
  /** Endereço de retorno que a oficina cadastra no app dela no marketplace. `null` = o serviço não tem endereço público configurado. */
  redirectUri: string | null;
  capabilities: string[];
  credentials: CredentialsGuide;
  options: OptionField[];
  accounts: MarketplaceAccount[];
}

/** Um tipo de conector, com nome e ordem de exibição definidos pelo `connections` (iguais em todos os produtos). */
export interface ConnectorFamily {
  key: string;
  label: string;
  description: string;
  order: number;
}

export interface MarketplaceOverview {
  /** Falso quando o Fixer não está configurado para falar com o serviço. */
  enabled: boolean;
  providers: MarketplaceProvider[];
  /** Os tipos que aparecem em `providers`, na ordem de exibição. */
  families: ConnectorFamily[];
  authorizationOutcomes: AuthorizationOutcomes;
}

interface RawProvider {
  slug: string;
  name: string;
  entitled: boolean;
  capabilities: string[];
  credentials: CredentialsGuide;
  options: OptionField[];
}
interface RawConnector {
  slug: string;
  family: string;
  presentation?: { icon?: string | null };
  entitled: boolean;
  /** Só no método com app OAuth: o endereço de retorno que a oficina cadastra no app dela no marketplace. */
  redirectUri?: string;
}
interface RawApp {
  id: string;
  connector: string;
  status: string;
  source: 'organization' | 'platform';
  version: number;
}
interface RawAccount {
  id: string;
  connector: string;
  label: string;
  state: string;
  health: string;
  displayName: string | null;
  status: AccountStatus;
  version: number;
}
interface RawChannel {
  id: string;
  provider: string;
  accountId: string;
  state: string;
}
type Started = { accountId: string; authorizeUrl: string };

const activeApp = (apps: RawApp[], connector: string, source: RawApp['source']) => apps.find((a) => a.connector === connector && a.status === 'active' && a.source === source);
const ifMatch = (version: number) => ({ 'if-match': `"${version}"` });

/**
 * O estado da conta em palavras. O texto da CONTA (precisa reconectar, aguardando autorização, com problema…) é do `connections`; só quando a conta está
 * bem é que o Fixer acrescenta o que é do uso dela: ligada à oficina, pausada ou ainda sem canal.
 */
export function statusOf(account: RawAccount, channel: RawChannel | undefined): AccountStatus {
  if (account.state !== 'active' || account.health !== 'ok') return account.status;
  if (!channel) return { label: 'Autorizada, não vinculada', tone: 'warn', hint: 'Falta vincular esta conta para ela passar a ser usada.' };
  if (channel.state === 'paused') return { label: 'Pausada', tone: 'muted' };
  if (channel.state === 'active') return { label: 'Conectada', tone: 'ok' };
  return { label: channel.state, tone: 'muted' };
}

/**
 * Contas de marketplace da oficina, para qualquer marketplace que a plataforma opere (a lista vem dos serviços, não daqui). A conta, o app e o retorno do OAuth
 * são do `connections`; o canal oficina → conta e a lista de marketplaces são do `marketplace`. O Fixer não tem lojas: o canal usa o id da organização como loja.
 * Token e segredo nunca passam por aqui. Todo erro sai por `toHttpException`.
 */
@Injectable()
export class MarketplaceService {
  constructor(
    private readonly client: MarketplaceClient,
    private readonly connections: ConnectionsClient,
    @Inject(MarketplaceConfig) private readonly cfg: MarketplaceSettings,
    @Inject(ConnectionsConfig) private readonly ccfg: ConnectionsSettings,
  ) {}

  private get enabled(): boolean {
    return this.client.enabled && this.connections.enabled;
  }

  async overview(orgId: string): Promise<MarketplaceOverview> {
    if (!this.enabled) return { enabled: false, providers: [], families: [], authorizationOutcomes: {} };
    return this.call(async () => {
      const [providers, connectors, apps, accounts, channels] = await Promise.all([
        this.client.request<{ items: RawProvider[] }>(orgId, 'GET', '/v1/providers'),
        this.connections.request<{ items: RawConnector[]; families: ConnectorFamily[]; canBringApp: boolean; authorizationOutcomes: AuthorizationOutcomes }>(orgId, 'GET', '/v1/connectors'),
        this.connections.request<{ items: RawApp[] }>(orgId, 'GET', '/v1/apps'),
        this.connections.request<{ items: RawAccount[] }>(orgId, 'GET', '/v1/accounts'),
        this.client.request<{ items: RawChannel[] }>(orgId, 'GET', '/v1/channels'),
      ]);
      const liveChannel = (accountId: string) => channels.items.find((c) => c.accountId === accountId && c.state !== 'revoked');
      const view = providers.items.map((p) => {
          const connector = connectors.items.find((c) => c.slug === p.slug);
          const usable = Boolean(connector?.entitled) && apps.items.some((a) => a.connector === p.slug && a.status === 'active');
          return {
            slug: p.slug,
            name: p.name,
            family: connector?.family ?? 'commerce',
            icon: connector?.presentation?.icon ?? null,
            entitled: p.entitled,
            ready: p.entitled && usable,
            canUseOwnApp: p.entitled && Boolean(connector?.entitled) && connectors.canBringApp === true,
            redirectUri: connector?.redirectUri ?? null,
            capabilities: p.capabilities,
            credentials: p.credentials,
            options: p.options,
            accounts: accounts.items
              .filter((a) => a.connector === p.slug && a.state !== 'revoked')
              .map((a) => {
                const channel = liveChannel(a.id);
                return { id: a.id, label: a.label, state: a.state, displayName: a.displayName, status: statusOf(a, channel), connection: channel ? { id: channel.id, state: channel.state } : null };
              }),
          };
      });
      const present = new Set(view.map((p) => p.family));
      return {
        enabled: true,
        authorizationOutcomes: connectors.authorizationOutcomes ?? {},
        families: (connectors.families ?? []).filter((f) => present.has(f.key)).sort((a, b) => a.order - b.order),
        providers: view,
      };
    });
  }

  /**
   * Inicia a autorização de uma conta. Se a oficina mandou as credenciais do app dela, cadastra (ou troca o segredo d)o app antes. Sem credenciais usa o app
   * que já houver: o dela, se cadastrou um, senão o compartilhado da plataforma. O endereço de retorno é registrado sozinho na lista permitida da oficina.
   * A conta nasce já concedida ao serviço `marketplace` (ele lê e publica com ela).
   */
  connect(orgId: string, provider: string, label: string, creds?: { clientId: string; clientSecret: string }): Promise<Started> {
    return this.call(async () => {
      if (creds) await this.upsertOwnApp(orgId, provider, creds.clientId, creds.clientSecret);
      const apps = (await this.connections.request<{ items: RawApp[] }>(orgId, 'GET', '/v1/apps')).items;
      const app = activeApp(apps, provider, 'organization') ?? activeApp(apps, provider, 'platform');
      if (!app) throw new ConflictException('Este marketplace ainda não está liberado para a sua oficina. Cadastre o aplicativo da sua oficina para conectar.');
      await this.ensureReturnUrl(orgId);
      return this.connections.request<Started>(orgId, 'POST', '/v1/accounts', {
        connector: provider,
        appId: app.id,
        label,
        consumer: this.ccfg.consumer,
        purposes: [...ACCOUNT_PURPOSES],
        returnUrl: this.cfg.returnUrl,
      });
    });
  }

  /** Cadastra ou troca as credenciais do app da própria oficina, sem iniciar autorização. */
  registerApp(orgId: string, provider: string, clientId: string, clientSecret: string): Promise<void> {
    return this.call(() => this.upsertOwnApp(orgId, provider, clientId, clientSecret));
  }

  reauthorize(orgId: string, accountId: string): Promise<Started> {
    return this.call(async () => {
      const account = await this.connections.request<RawAccount>(orgId, 'GET', `/v1/accounts/${accountId}`);
      await this.ensureReturnUrl(orgId);
      return this.connections.request<Started>(orgId, 'POST', `/v1/accounts/${accountId}:reauthorize`, { returnUrl: this.cfg.returnUrl }, ifMatch(account.version));
    });
  }

  /** Liga a conta autorizada à oficina (canal loja → conta). O marketplace da conta vem do `connections`, nunca do pedido. */
  link(orgId: string, accountId: string): Promise<unknown> {
    return this.call(async () => {
      const account = await this.connections.request<RawAccount>(orgId, 'GET', `/v1/accounts/${accountId}`);
      if (!account?.connector) throw new NotFoundException('Não encontrado.');
      return this.client.request(orgId, 'PUT', `/v1/channels/${orgId}/${account.connector}`, { accountId });
    });
  }

  /** Revoga a conta no `connections`; o canal dela é revogado pelo `marketplace` ao receber o aviso (`account.revoked`). */
  revoke(orgId: string, accountId: string): Promise<unknown> {
    return this.call(async () => {
      const account = await this.connections.request<RawAccount>(orgId, 'GET', `/v1/accounts/${accountId}`);
      return this.connections.request(orgId, 'POST', `/v1/accounts/${accountId}:revoke`, {}, ifMatch(account.version));
    });
  }

  setConnectionState(orgId: string, channelId: string, action: 'pause' | 'resume'): Promise<unknown> {
    return this.call(() => this.client.request(orgId, 'POST', `/v1/channels/${channelId}/${action}`, {}));
  }

  private async upsertOwnApp(orgId: string, provider: string, clientId: string, clientSecret: string): Promise<void> {
    const fields = { clientId, clientSecret };
    const apps = await this.connections.request<{ items: RawApp[] }>(orgId, 'GET', '/v1/apps');
    const current = activeApp(apps.items, provider, 'organization');
    if (current) await this.connections.request(orgId, 'PUT', `/v1/apps/${current.id}/secrets`, { fields }, ifMatch(current.version));
    else await this.connections.request(orgId, 'POST', '/v1/apps', { connector: provider, label: `${provider}-${Date.now().toString(36)}`, fields });
  }

  /**
   * O serviço só redireciona para endereços que a organização cadastrou (lista exata, no `connections`). O Fixer cadastra o próprio endereço de retorno, uma
   * vez, antes de iniciar a autorização: a oficina não precisa saber disso. Preserva o resto da configuração e respeita a versão (If-Match).
   */
  private async ensureReturnUrl(orgId: string): Promise<void> {
    const cur = await this.connections.request<{ settings: { oauth?: { allowedReturnUrls?: string[] } } & Record<string, unknown>; version: number }>(orgId, 'GET', '/v1/settings');
    const urls = cur.settings.oauth?.allowedReturnUrls ?? [];
    if (urls.includes(this.cfg.returnUrl)) return;
    const next = { ...cur.settings, oauth: { ...cur.settings.oauth, allowedReturnUrls: [...urls, this.cfg.returnUrl] } };
    await this.connections.request(orgId, 'PUT', '/v1/settings', next, ifMatch(cur.version));
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.enabled) throw new ServiceUnavailableException('Marketplaces não está configurado neste ambiente.');
    try {
      return await fn();
    } catch (err) {
      throw toHttpException(err);
    }
  }
}
