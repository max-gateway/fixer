import { Injectable } from '@nestjs/common';

/**
 * Página Conexões (docs/specs/connections.md §8.2 na plataforma): onde está o `connections` e para onde o navegador volta depois de autorizar. A API chama o
 * serviço com o TOKEN DA PESSOA (o consentimento é dado por pessoa, §5.4), sem client próprio. Sem URL e endereço de retorno, a tela diz "não disponível".
 */
@Injectable()
export class ConnectionsPageConfig {
  readonly baseUrl = (process.env.CONNECTIONS_URL ?? '').replace(/\/+$/, '');
  /** Igual a uma entrada de `oauth.allowedReturnUrls` da oficina; a API a cadastra sozinha antes de autorizar. */
  readonly returnUrl = process.env.CONNECTIONS_RETURN_URL ?? '';
  readonly timeoutMs = Number(process.env.CONNECTIONS_TIMEOUT_MS ?? 5000);

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.returnUrl);
  }
}
