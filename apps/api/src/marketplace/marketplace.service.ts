import { Inject, Injectable, NotFoundException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import type { Caller } from '@max-gateway/connections-client';
import { CONNECTIONS_PAGE, type ConnectionsPage } from '../connections/connections.controller.js';
import { MarketplaceConfig } from './marketplace.config.js';
import { ServiceHttp, serviceToken, toHttpException } from './marketplace.http.js';

/** O cliente do `marketplace` com o client `fixer-marketplace`; `null` quando o Fixer não está configurado para falar com o serviço. */
export const MARKETPLACE_HTTP = Symbol('MARKETPLACE_HTTP');

export function buildMarketplaceHttp(mk: MarketplaceConfig, http: typeof fetch = fetch): ServiceHttp | null {
  if (!mk.enabled) return null;
  return new ServiceHttp({ baseUrl: mk.baseUrl, token: serviceToken(mk, http), timeoutMs: mk.timeoutMs, fetch: http });
}

export interface ProviderView {
  slug: string;
  name: string;
  capabilities: string[];
}
export interface ChannelView {
  id: string;
  storeId: string;
  provider: string;
  accountId: string;
  state: string;
}

/** O que a tela de Marketplaces recebe: os marketplaces que o serviço opera e os canais vivos da oficina. As contas vêm da página Conexões. */
export interface MarketplaceOverview {
  enabled: boolean;
  providers: ProviderView[];
  channels: ChannelView[];
}

/**
 * O canal oficina → conta em cada marketplace (o que é do DOMÍNIO; spec connections §8.2 na plataforma). O Fixer não tem lojas: o canal usa o id da organização
 * como loja. Conectar, reautorizar e desconectar a conta é na página Conexões. Token e segredo nunca passam por aqui.
 */
@Injectable()
export class MarketplaceService {
  constructor(
    @Inject(MARKETPLACE_HTTP) private readonly mk: ServiceHttp | null,
    @Inject(CONNECTIONS_PAGE) private readonly connections: ConnectionsPage | null,
  ) {}

  private async call<T>(fn: (mk: ServiceHttp) => Promise<T>): Promise<T> {
    if (!this.mk) throw new ServiceUnavailableException('Marketplaces não está configurado neste ambiente.');
    try {
      return await fn(this.mk);
    } catch (err) {
      throw toHttpException(err);
    }
  }

  async overview(orgId: string): Promise<MarketplaceOverview> {
    if (!this.mk) return { enabled: false, providers: [], channels: [] };
    return this.call(async (mk) => {
      const [providers, channels] = await Promise.all([
        mk.request<{ items: ProviderView[] }>(orgId, 'GET', '/v1/providers'),
        mk.request<{ items: ChannelView[] }>(orgId, 'GET', '/v1/channels'),
      ]);
      return {
        enabled: true,
        providers: providers.items.map((p) => ({ slug: p.slug, name: p.name, capabilities: p.capabilities ?? [] })),
        channels: channels.items.filter((c) => c.state !== 'revoked').map((c) => ({ id: c.id, storeId: c.storeId, provider: c.provider, accountId: c.accountId, state: c.state })),
      };
    });
  }

  /** Liga a conta à oficina. O marketplace da conta vem do `connections` (lido com o token da pessoa), nunca do pedido. */
  link(who: Caller, accountId: string): Promise<unknown> {
    return this.call(async (mk) => {
      if (!this.connections) throw new ServiceUnavailableException('Conexões não está configurado neste ambiente.');
      const account = await this.connections.management.account(who, accountId);
      if (!account?.connector) throw new NotFoundException();
      if (account.state !== 'active') throw new BadRequestException('A conta ainda não está autorizada.');
      return mk.request(who.orgId, 'PUT', `/v1/channels/${encodeURIComponent(who.orgId)}/${account.connector}`, { accountId });
    });
  }

  setChannelState(orgId: string, channelId: string, action: 'pause' | 'resume'): Promise<unknown> {
    return this.call((mk) => mk.request(orgId, 'POST', `/v1/channels/${channelId}/${action}`, {}));
  }
}
