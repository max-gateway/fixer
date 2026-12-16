import { HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { toHttpException as connectionsError } from '../connections/connections.controller.js';

/** O `marketplace` respondeu com erro do padrão da plataforma (`{ error: { code, message } }`), ou não respondeu (`status` 503). */
export class ServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

/** Token de serviço de UM serviço da plataforma: `invalidate` descarta o guardado quando o serviço devolve 401. */
export interface ServiceToken {
  get(): Promise<string>;
  invalidate(): void;
}

/** Erro de um dos serviços → resposta à pessoa. Recusas de regra (4xx) levam a mensagem do serviço, escrita para pessoas; o resto vira indisponibilidade. */
export function toHttpException(err: unknown): HttpException {
  if (err instanceof HttpException) return err;
  if (err instanceof ServiceError) {
    if ([400, 403, 404, 409, 422].includes(err.status)) return new HttpException({ message: err.status === 404 ? 'Não encontrado.' : err.message }, err.status);
    return new HttpException({ message: 'O serviço de marketplaces está indisponível. Tente de novo em instantes.' }, 503);
  }
  return connectionsError(err);
}

export type Method = 'GET' | 'POST' | 'PUT';

/**
 * Cliente do `marketplace` com o client do Fixer e a organização em `X-Org-Id`. Um 401 descarta o token e repete UMA vez, com a MESMA `Idempotency-Key`.
 */
export class ServiceHttp {
  constructor(private readonly o: { baseUrl: string; token: ServiceToken; timeoutMs: number; fetch?: typeof fetch }) {}

  async request<T>(orgId: string, method: Method, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = method === 'GET' ? {} : { 'idempotency-key': randomUUID() };
    let res = await this.send(orgId, method, path, body, await this.o.token.get(), headers);
    if (res.status === 401) {
      this.o.token.invalidate();
      res = await this.send(orgId, method, path, body, await this.o.token.get(), headers);
    }
    const json = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    if (!res.ok) throw new ServiceError(res.status, json.error?.code ?? 'error', json.error?.message ?? `HTTP ${res.status}`);
    return json as T;
  }

  private async send(orgId: string, method: Method, path: string, body: unknown, token: string, extra: Record<string, string>): Promise<Response> {
    try {
      return await (this.o.fetch ?? fetch)(`${this.o.baseUrl}${path}`, {
        method,
        headers: { ...extra, authorization: `Bearer ${token}`, 'x-org-id': orgId, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
    } catch (err) {
      throw new ServiceError(503, 'unavailable', `serviço inacessível: ${(err as Error).message}`);
    }
  }
}

export interface TokenSettings {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  timeoutMs: number;
}

/**
 * Token de serviço (client credentials do Keycloak) de UM serviço da plataforma, em cache até perto de vencer, uma busca de cada vez. `invalidate` descarta o guardado
 * quando o serviço devolve 401 (token revogado ou chave rotacionada antes de vencer). Um por serviço, cada um com o próprio client.
 */
export function serviceToken(cfg: TokenSettings, http: typeof fetch = fetch): ServiceToken {
  let cached: { value: string; until: number } | null = null;
  let inflight: Promise<string> | null = null;
  const load = async (): Promise<string> => {
    const res = await http(cfg.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.clientId, client_secret: cfg.clientSecret }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!res.ok || !json.access_token) throw new ServiceError(502, 'token', 'Não foi possível obter o token do serviço');
    cached = { value: json.access_token, until: Date.now() + Math.max(0, (json.expires_in ?? 60) - 30) * 1000 };
    return json.access_token;
  };
  return {
    get: () => {
      if (cached && cached.until > Date.now()) return Promise.resolve(cached.value);
      inflight ??= load().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    invalidate: () => {
      cached = null;
    },
  };
}
