import { Injectable } from '@nestjs/common';
import { ControlPlaneSnapshots, type EntitlementSnapshot } from '@max-gateway/tenancy';
import { ControlPlaneConfig } from './control-plane.config.js';
import { FIXER_NAMESPACE } from '../auth/permissions.catalog.js';

/**
 * Fala com o control plane: o snapshot de licença ASSINADO (validado pelo `@max-gateway/tenancy`: JWKS, emissor, organização, produto, algoritmo) e o
 * envio de consumo. O Fixer não interpreta claim de licença por conta própria: recebe o modo já calculado pelo control plane e as capacidades do
 * namespace `fixer` (licença completa: toda capacidade registrada vem, com o valor do plano ou o padrão do manifesto).
 */
@Injectable()
export class ControlPlaneClient {
  private snapshots?: ControlPlaneSnapshots;

  constructor(private readonly cfg: ControlPlaneConfig) {}

  /** `null` quando a organização não tem assinatura neste produto (404). Lança em qualquer outra falha (assinatura, rede, contrato). */
  async snapshot(orgId: string): Promise<EntitlementSnapshot | null> {
    const { url, apiKey, product, issuer } = this.cfg;
    if (!url || !apiKey) throw new Error('Control plane não configurado');
    this.snapshots ??= new ControlPlaneSnapshots({ baseUrl: url, apiKey, issuer, namespaces: [FIXER_NAMESPACE], timeoutMs: 10_000 });
    return this.snapshots.snapshot(orgId, product);
  }

  /**
   * Informa o total do período até agora (idempotente: o último valor vence). `false` quando o control plane não conhece a
   * assinatura (404): não é erro do envio. Qualquer outra falha lança.
   */
  async reportUsage(orgId: string, metric: string, quantity: number): Promise<boolean> {
    const { url, apiKey, product } = this.cfg;
    if (!url || !apiKey) throw new Error('Control plane não configurado');
    const res = await fetch(`${url}/v1/usage`, {
      method: 'PUT',
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: orgId, product, metric, quantity }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`Control plane respondeu ${res.status} ao informar o uso`);
    return true;
  }
}
