import { HttpException } from '@nestjs/common';
import { ServiceError, type ServiceToken } from '@max-gateway/marketplace-accounts';

/** Erro do serviço → resposta à pessoa. Recusas de regra (4xx) levam a mensagem do serviço, escrita para pessoas; o resto vira indisponibilidade. */
export function toHttpException(err: unknown): HttpException {
  if (err instanceof HttpException) return err;
  if (err instanceof ServiceError && [400, 403, 404, 409, 422].includes(err.status)) {
    return new HttpException({ message: err.status === 404 ? 'Não encontrado.' : err.message }, err.status);
  }
  return new HttpException({ message: 'O serviço de marketplaces está indisponível. Tente de novo em instantes.' }, 503);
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
