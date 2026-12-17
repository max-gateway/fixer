import { deleteJson, getJson, patchJson, postJson, putJson } from '@/lib/client-api';
import type { Catalog, InviteInput, InviteResult, Me, MembersResponse, Role, RoleInput } from './types';

/** Como falar HTTP. Injetável: os testes e outros hosts (ex.: um backoffice) trocam o transporte sem tocar nos componentes. */
export type Transport = {
  get<T>(path: string, fallback?: string): Promise<T>;
  post<T>(path: string, body: unknown, fallback?: string): Promise<T>;
  put<T>(path: string, body: unknown, fallback?: string): Promise<T>;
  patch<T>(path: string, body: unknown, fallback?: string): Promise<T>;
  del<T>(path: string, fallback?: string): Promise<T>;
};

/** Transporte padrão da web: o proxy `/api/*` do Next, que anexa o token e a oficina ativa. */
export const proxyTransport = (base = '/api'): Transport => ({
  get: (p, f) => getJson(`${base}${p}`, f),
  post: (p, b, f) => postJson(`${base}${p}`, b, f),
  put: (p, b, f) => putJson(`${base}${p}`, b, f),
  patch: (p, b, f) => patchJson(`${base}${p}`, b, f),
  del: (p, f) => deleteJson(`${base}${p}`, f),
});

const enc = encodeURIComponent;

/** Cliente tipado da API de acessos. Sem React: dá para usar em qualquer lugar. */
export function createAccessApi(t: Transport = proxyTransport()) {
  return {
    me: () => t.get<Me>('/access/me'),
    catalog: () => t.get<Catalog>('/access/catalog', 'Não foi possível carregar as permissões.'),
    roles: () => t.get<Role[]>('/access/roles', 'Não foi possível carregar os papéis.'),
    members: () => t.get<MembersResponse>('/access/members', 'Não foi possível carregar as pessoas.'),

    invite: (body: InviteInput) => t.post<InviteResult>('/access/members', body, 'Não foi possível enviar o convite.'),
    setRoles: (userId: string, roleIds: string[]) => t.put<{ userId: string }>(`/access/members/${enc(userId)}/roles`, { roleIds }, 'Não foi possível salvar os papéis.'),
    /** Volta a pessoa ao padrão do papel da conta (apaga os papéis atribuídos no Fixer). */
    resetRoles: (userId: string) => t.del<{ userId: string }>(`/access/members/${enc(userId)}/roles`, 'Não foi possível voltar ao padrão.'),
    deactivate: (userId: string) => t.post(`/access/members/${enc(userId)}/deactivate`, {}, 'Não foi possível desativar.'),
    reactivate: (userId: string) => t.post(`/access/members/${enc(userId)}/reactivate`, {}, 'Não foi possível reativar.'),

    createRole: (body: RoleInput) => t.post<{ id: string }>('/access/roles', body, 'Não foi possível criar o papel.'),
    updateRole: (id: string, body: Partial<RoleInput>) => t.patch<{ id: string }>(`/access/roles/${enc(id)}`, body, 'Não foi possível salvar o papel.'),
    deleteRole: (id: string) => t.del<{ affectedMembers: number }>(`/access/roles/${enc(id)}`, 'Não foi possível excluir o papel.'),
  };
}

export type AccessApi = ReturnType<typeof createAccessApi>;
