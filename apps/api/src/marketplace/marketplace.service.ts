import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { MarketplaceAccounts, ServiceHttp, statusOf, type MarketplaceOverview as AccountsOverview, type Started } from '@max-gateway/marketplace-accounts';
import { MarketplaceConfig, ConnectionsConfig } from './marketplace.config.js';
import { serviceToken, toHttpException } from './marketplace.http.js';

export { statusOf };
export type {
  AccountStatus,
  AuthorizationOutcomes,
  ConnectorFamily,
  CredentialsGuide,
  MarketplaceAccount,
  MarketplaceProvider,
  OptionField,
} from '@max-gateway/marketplace-accounts';

/** Direito do plano (control plane) que libera um marketplace; o serviço `connections` confere o mesmo direito e fecha por padrão. */
export const providerFeature = (slug: string): string => `connections.connector.${slug}`;

/** O `MarketplaceAccounts` do pacote compartilhado; `null` quando o Fixer não está configurado para falar com o `connections` e o `marketplace`. */
export const MARKETPLACE_ACCOUNTS = Symbol('MARKETPLACE_ACCOUNTS');

/** Liga o pacote aos dois clients do Fixer: `fixer-connections` no `connections` (contas e apps) e `fixer-marketplace` no `marketplace` (canais e a lista). */
export function buildMarketplaceAccounts(mk: MarketplaceConfig, cx: ConnectionsConfig, http: typeof fetch = fetch): MarketplaceAccounts | null {
  if (!mk.enabled || !cx.enabled) return null;
  return new MarketplaceAccounts({
    connections: new ServiceHttp({ baseUrl: cx.baseUrl, token: serviceToken(cx, http), idempotent: true, timeoutMs: cx.timeoutMs, fetch: http }),
    marketplace: new ServiceHttp({ baseUrl: mk.baseUrl, token: serviceToken(mk, http), timeoutMs: mk.timeoutMs, fetch: http }),
    returnUrl: mk.returnUrl,
  });
}

/** O que a tela recebe: a visão do pacote mais o aviso de que o Fixer está (ou não) configurado para falar com os serviços. */
export type MarketplaceOverview = Partial<AccountsOverview> & Pick<AccountsOverview, 'providers' | 'families' | 'authorizationOutcomes'> & { enabled: boolean };

/**
 * Contas de marketplace da oficina, para qualquer marketplace que a plataforma opere (a lista vem dos serviços, não daqui). Toda a regra (apps, conta, retorno do
 * OAuth, canal) é do pacote `@max-gateway/marketplace-accounts`; o Fixer só diz quem é a oficina (a organização) e traduz erro em resposta. O Fixer não tem lojas:
 * o canal usa o id da organização como loja (padrão do pacote). Token e segredo nunca passam por aqui.
 */
@Injectable()
export class MarketplaceService {
  constructor(@Inject(MARKETPLACE_ACCOUNTS) private readonly accounts: MarketplaceAccounts | null) {}

  private async call<T>(fn: (a: MarketplaceAccounts) => Promise<T>): Promise<T> {
    if (!this.accounts) throw new ServiceUnavailableException('Marketplaces não está configurado neste ambiente.');
    try {
      return await fn(this.accounts);
    } catch (err) {
      throw toHttpException(err);
    }
  }

  async overview(orgId: string): Promise<MarketplaceOverview> {
    if (!this.accounts) return { enabled: false, providers: [], families: [], authorizationOutcomes: {} };
    return this.call(async (a) => ({ enabled: true, ...(await a.overview(orgId)) }));
  }

  connect(orgId: string, provider: string, label: string, creds?: { clientId: string; clientSecret: string }): Promise<Started> {
    return this.call((a) => a.connect(orgId, provider, label, creds));
  }

  registerApp(orgId: string, provider: string, clientId: string, clientSecret: string): Promise<void> {
    return this.call((a) => a.registerApp(orgId, provider, clientId, clientSecret));
  }

  reauthorize(orgId: string, accountId: string): Promise<Started> {
    return this.call((a) => a.reauthorize(orgId, accountId));
  }

  /** Liga a conta autorizada à oficina (canal loja → conta; a loja é a própria organização). */
  link(orgId: string, accountId: string): Promise<unknown> {
    return this.call((a) => a.link(orgId, accountId));
  }

  revoke(orgId: string, accountId: string): Promise<unknown> {
    return this.call((a) => a.revoke(orgId, accountId));
  }

  setConnectionState(orgId: string, channelId: string, action: 'pause' | 'resume'): Promise<unknown> {
    return this.call((a) => (action === 'pause' ? a.pauseChannel(orgId, channelId) : a.resumeChannel(orgId, channelId)));
  }
}
