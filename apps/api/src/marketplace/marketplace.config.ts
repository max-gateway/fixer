import { Injectable } from '@nestjs/common';

/** O que um cliente de serviço da plataforma precisa: onde está, como pegar o token e quanto esperar. */
export interface ServiceSettings {
  baseUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  timeoutMs: number;
}

/** Tudo que o cliente do marketplace precisa. Os testes montam um objeto desta forma. */
export interface MarketplaceSettings extends ServiceSettings {
  enabled: boolean;
  /** Para onde o navegador volta depois de autorizar. Precisa estar em `oauth.allowedReturnUrls` da organização (no `connections`), igual, sem curinga. */
  returnUrl: string;
}

/** O `connections`: apps OAuth, contas e o endereço de retorno. */
export interface ConnectionsSettings extends ServiceSettings {
  enabled: boolean;
  /** Quem o `connections` reconhece como usuário das contas (client do serviço `marketplace`): a concessão de cada conta vai para ele. */
  consumer: string;
}

/** O que o Fixer pede ao `connections` ao criar uma conta: o marketplace lê e publica com ela. */
export const ACCOUNT_PURPOSES = ['commerce.read', 'commerce.publish'] as const;

/**
 * Integração com o serviço `marketplace` da plataforma (canais loja → conta, publicação). Opcional: sem URL, credencial e endereço de retorno, a tela de
 * Marketplaces mostra "não disponível" e a API segue como sempre. O Fixer fala com o serviço como o client `fixer-marketplace` (client credentials); a
 * organização vem da concessão do registro, escolhida por `X-Org-Id`.
 */
@Injectable()
export class MarketplaceConfig implements MarketplaceSettings {
  readonly baseUrl = (process.env.MARKETPLACE_URL ?? '').replace(/\/+$/, '');
  readonly tokenUrl = process.env.MARKETPLACE_TOKEN_URL ?? '';
  readonly clientId = process.env.MARKETPLACE_CLIENT_ID ?? 'fixer-marketplace';
  readonly clientSecret = process.env.MARKETPLACE_CLIENT_SECRET ?? '';
  readonly returnUrl = process.env.MARKETPLACE_RETURN_URL ?? '';
  readonly timeoutMs = Number(process.env.MARKETPLACE_TIMEOUT_MS ?? 5000);

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.tokenUrl && this.clientSecret && this.returnUrl);
  }
}

/**
 * Integração com o serviço `connections` (dono das contas externas, spec connections D44). Client `fixer-connections`, audiência `connections`. O endereço do
 * token é o mesmo do Keycloak (padrão: o do marketplace). Sem URL e segredo, a tela de Marketplaces fica indisponível, como sem o marketplace.
 */
@Injectable()
export class ConnectionsConfig implements ConnectionsSettings {
  readonly baseUrl = (process.env.CONNECTIONS_URL ?? '').replace(/\/+$/, '');
  readonly tokenUrl = process.env.CONNECTIONS_TOKEN_URL ?? process.env.MARKETPLACE_TOKEN_URL ?? '';
  readonly clientId = process.env.CONNECTIONS_CLIENT_ID ?? 'fixer-connections';
  readonly clientSecret = process.env.CONNECTIONS_CLIENT_SECRET ?? '';
  readonly consumer = process.env.CONNECTIONS_CONSUMER ?? 'marketplace-connections';
  readonly timeoutMs = Number(process.env.CONNECTIONS_TIMEOUT_MS ?? 5000);

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.tokenUrl && this.clientSecret);
  }
}
