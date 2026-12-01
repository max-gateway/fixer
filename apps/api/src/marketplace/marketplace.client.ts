import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { ConnectionsConfig, MarketplaceConfig, type ConnectionsSettings, type MarketplaceSettings, type ServiceSettings } from './marketplace.config.js';

/** Token de injeção do `fetch` (só os testes o trocam). */
export const MARKETPLACE_FETCH = Symbol('MARKETPLACE_FETCH');

/** O serviço respondeu com erro do padrão da plataforma: `{ error: { code, message } }`. */
export class MarketplaceRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Erro do serviço → resposta à pessoa. Recusas de regra (4xx) levam a mensagem do serviço, escrita para pessoas; o resto vira indisponibilidade. */
export function toHttpException(err: unknown): HttpException {
  if (err instanceof HttpException) return err;
  if (err instanceof MarketplaceRequestError && [400, 403, 404, 409, 422].includes(err.status)) {
    return new HttpException({ message: err.status === 404 ? 'Não encontrado.' : err.message }, err.status);
  }
  return new HttpException({ message: 'O serviço de marketplaces está indisponível. Tente de novo em instantes.' }, 503);
}

/**
 * Cliente de um serviço da plataforma: token de serviço em cache (client credentials do Keycloak) e a organização em `X-Org-Id`. Um por serviço, cada um com o
 * próprio client e a própria audiência: o `marketplace` (canais) e o `connections` (apps e contas) são serviços diferentes e nunca dividem credencial.
 */
abstract class ServiceClient {
  private token?: { value: string; until: number };
  /** Escrita com `Idempotency-Key` (o `connections` a exige em toda escrita). */
  protected readonly idempotent: boolean = false;

  protected constructor(
    protected readonly cfg: ServiceSettings,
    protected readonly http: typeof fetch,
  ) {}

  abstract get enabled(): boolean;

  async request<T>(orgId: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    // A mesma chave nas duas tentativas: o 401 repetido não pode virar uma escrita dupla.
    const headers = this.idempotent && method !== 'GET' ? { 'idempotency-key': randomUUID(), ...extraHeaders } : extraHeaders;
    const res = await this.send(orgId, method, path, body, await this.accessToken(), headers);
    if (res.status !== 401) return this.read<T>(res);
    // Token revogado ou chave rotacionada antes de vencer: descarta e tenta uma vez com outro.
    this.token = undefined;
    return this.read<T>(await this.send(orgId, method, path, body, await this.accessToken(), headers));
  }

  private send(orgId: string, method: string, path: string, body: unknown, token: string, extraHeaders: Record<string, string>): Promise<Response> {
    return this.http(`${this.cfg.baseUrl}${path}`, {
      method,
      headers: { ...extraHeaders, authorization: `Bearer ${token}`, 'x-org-id': orgId, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });
  }

  private async read<T>(res: Response): Promise<T> {
    const json = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    if (!res.ok) throw new MarketplaceRequestError(res.status, json.error?.code ?? 'error', json.error?.message ?? `HTTP ${res.status}`);
    return json as T;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const res = await this.http(this.cfg.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret }),
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!res.ok || !json.access_token) throw new MarketplaceRequestError(502, 'token', 'Não foi possível obter o token do serviço');
    this.token = { value: json.access_token, until: Date.now() + Math.max(0, (json.expires_in ?? 60) - 30) * 1000 };
    return json.access_token;
  }
}

/** Canais loja → conta, prontidão e a lista de marketplaces: o serviço `marketplace`. */
@Injectable()
export class MarketplaceClient extends ServiceClient {
  constructor(
    @Inject(MarketplaceConfig) cfg: MarketplaceSettings,
    @Optional() @Inject(MARKETPLACE_FETCH) http: typeof fetch = fetch,
  ) {
    super(cfg, http);
  }

  get enabled(): boolean {
    return (this.cfg as MarketplaceSettings).enabled;
  }
}

/** Apps OAuth, contas e o endereço de retorno da autorização: o serviço `connections` (dono das contas externas). */
@Injectable()
export class ConnectionsClient extends ServiceClient {
  protected override readonly idempotent = true;

  constructor(
    @Inject(ConnectionsConfig) cfg: ConnectionsSettings,
    @Optional() @Inject(MARKETPLACE_FETCH) http: typeof fetch = fetch,
  ) {
    super(cfg, http);
  }

  get enabled(): boolean {
    return (this.cfg as ConnectionsSettings).enabled;
  }
}
