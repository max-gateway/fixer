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
}

/**
 * Integração com o serviço `marketplace` da plataforma (a lista de marketplaces e o canal oficina → conta). Opcional: sem URL e credencial, a tela de
 * Marketplaces mostra "não disponível". O Fixer fala com o serviço como o client `fixer-marketplace` (client credentials); a organização vem da concessão do
 * registro, escolhida por `X-Org-Id`. As contas são do `connections` (página Conexões).
 */
@Injectable()
export class MarketplaceConfig implements MarketplaceSettings {
  readonly baseUrl = (process.env.MARKETPLACE_URL ?? '').replace(/\/+$/, '');
  readonly tokenUrl = process.env.MARKETPLACE_TOKEN_URL ?? '';
  readonly clientId = process.env.MARKETPLACE_CLIENT_ID ?? 'fixer-marketplace';
  readonly clientSecret = process.env.MARKETPLACE_CLIENT_SECRET ?? '';
  readonly timeoutMs = Number(process.env.MARKETPLACE_TIMEOUT_MS ?? 5000);

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.tokenUrl && this.clientSecret);
  }
}
