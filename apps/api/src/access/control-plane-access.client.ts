import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ControlPlaneConfig } from '../control-plane/control-plane.config.js';

/** Membro da conta como o control plane o lista (`GET /v1/orgs/{org}/members`). */
export interface CpMember {
  userId: string;
  email: string;
  name: string;
  /** Papel na CONTA: owner | admin | member | billing. */
  role: string;
  status: 'active' | 'disabled';
  /** Situação da criação da identidade (login) no Keycloak. */
  identity: string;
  hasLogin: boolean;
}

export interface CpRole {
  id: string;
  namespace: string;
  key: string;
  name: string;
  description: string;
  permissions: string[];
  status: 'active' | 'deprecated';
  version: number;
  /** `true` = papel próprio da conta; `false` = papel de sistema (do manifesto). */
  custom: boolean;
}

export interface CpNamespaceAccess {
  namespace: string;
  source: 'explicit' | 'default';
  roles: { roleId: string; key: string; custom: boolean; storeScope: 'all' | 'list'; stores: string[] }[];
  grants: { stores: '*' | string[]; permissions: string[] }[];
}

export interface CpMemberAccess {
  userId: string;
  status: string;
  accountRole: string;
  namespaces: CpNamespaceAccess[];
}

/**
 * Cliente da API de contas e acesso do control plane, com a chave `product` presa ao Fixer (spec control-plane-contas-e-acesso §5.4). O Fixer é CLIENTE:
 * as regras (quem administra o quê, papel do dono, escopo, permissão descontinuada) são do control plane, e o erro dele chega à tela com o mesmo status e
 * o mesmo código. A autoria registrada na auditoria do control plane é a chave do Fixer.
 */
@Injectable()
export class ControlPlaneAccessClient {
  constructor(private readonly cfg: ControlPlaneConfig) {}

  listMembers(orgId: string): Promise<{ members: CpMember[] }> {
    return this.call('GET', `/v1/orgs/${orgId}/members`);
  }

  memberAccess(orgId: string, userId: string): Promise<CpMemberAccess> {
    return this.call('GET', `/v1/orgs/${orgId}/members/${userId}/access`);
  }

  /** Convida (ou reativa) a pessoa na conta. A identidade é criada pelo control plane (`identity: pending`). */
  addMember(orgId: string, body: { email: string; name: string; role: 'admin' | 'member' | 'billing' }): Promise<{ userId: string; email: string; role: string; identity: string }> {
    return this.call('POST', `/v1/orgs/${orgId}/members`, body);
  }

  /** Desativa a pessoa na conta (o vínculo fica como rastro; o dono não sai). */
  removeMember(orgId: string, userId: string): Promise<{ userId: string; removed: boolean; changed: boolean }> {
    return this.call('DELETE', `/v1/orgs/${orgId}/members/${userId}`);
  }

  listRoles(orgId: string, namespace: string): Promise<{ roles: CpRole[] }> {
    return this.call('GET', `/v1/orgs/${orgId}/roles?namespace=${encodeURIComponent(namespace)}&include=system`);
  }

  createRole(orgId: string, body: { namespace: string; key: string; name: string; description?: string; permissions: string[] }): Promise<CpRole> {
    return this.call('POST', `/v1/orgs/${orgId}/roles`, body);
  }

  updateRole(orgId: string, roleId: string, body: { name: string; description?: string; permissions: string[] }): Promise<CpRole> {
    return this.call('PUT', `/v1/orgs/${orgId}/roles/${roleId}`, body);
  }

  deleteRole(orgId: string, roleId: string): Promise<unknown> {
    return this.call('DELETE', `/v1/orgs/${orgId}/roles/${roleId}`);
  }

  putAssignment(orgId: string, userId: string, roleId: string): Promise<unknown> {
    return this.call('PUT', `/v1/orgs/${orgId}/members/${userId}/assignments/${roleId}`, { storeScope: 'all' });
  }

  deleteAssignment(orgId: string, userId: string, roleId: string): Promise<unknown> {
    return this.call('DELETE', `/v1/orgs/${orgId}/members/${userId}/assignments/${roleId}`, {});
  }

  /** Volta o membro ao padrão do papel da conta no namespace. */
  resetNamespace(orgId: string, userId: string, namespace: string): Promise<unknown> {
    return this.call('DELETE', `/v1/orgs/${orgId}/members/${userId}/access/${encodeURIComponent(namespace)}`, {});
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { url, apiKey } = this.cfg;
    if (!url || !apiKey) throw unavailable('control plane não configurado (CONTROL_PLANE_URL, CONTROL_PLANE_API_KEY)');
    let res: Response;
    try {
      res = await fetch(`${url}${path}`, {
        method,
        headers: { 'x-api-key': apiKey, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw unavailable(`control plane inacessível: ${(err as Error).message}`);
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return json as T;
    // O control plane responde `{ code, message }` (ou `{ error: { code, message } }`); o status e o código passam como estão.
    const e = (json.error && typeof json.error === 'object' ? json.error : json) as { code?: unknown; message?: unknown };
    const code = typeof e.code === 'string' ? e.code : `control_plane_${res.status}`;
    const message = typeof e.message === 'string' ? e.message : `control plane respondeu ${res.status}`;
    // 401/403 do control plane é configuração do Fixer (chave errada ou de outro produto), não falta de permissão da pessoa.
    if (res.status === 401 || res.status === 403) throw unavailable(`chave do control plane recusada (${code})`);
    throw new HttpException({ statusCode: res.status, error: code, message }, res.status);
  }
}

const unavailable = (message: string) => new HttpException({ statusCode: 503, error: 'control_plane_unavailable', message }, HttpStatus.SERVICE_UNAVAILABLE);
