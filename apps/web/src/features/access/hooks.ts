'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { createAccessApi, type AccessApi } from './api';
import type { AccessInitial, InviteInput, RoleInput } from './types';

const KEY = ['access'] as const;

/** O cliente da API vem por contexto: o padrão usa o proxy da web; testes e outros hosts injetam o seu. */
export const AccessApiContext = createContext<AccessApi>(createAccessApi());
const useApi = () => useContext(AccessApiContext);

export function useAccessData(initial: AccessInitial) {
  const api = useApi();
  const me = useQuery({ queryKey: [...KEY, 'me'], queryFn: api.me, initialData: initial.me, staleTime: 30_000 });
  const catalog = useQuery({ queryKey: [...KEY, 'catalog'], queryFn: api.catalog, initialData: initial.catalog, staleTime: Infinity });
  const roles = useQuery({ queryKey: [...KEY, 'roles'], queryFn: api.roles, initialData: initial.roles });
  const members = useQuery({ queryKey: [...KEY, 'members'], queryFn: api.members, initialData: initial.members });
  return { me: me.data, catalog: catalog.data, roles: roles.data, members: members.data, refreshing: roles.isFetching || members.isFetching };
}

/** Mutações: todas renovam pessoas, papéis, permissões do próprio usuário ao terminar. */
export function useAccessActions() {
  const api = useApi();
  const qc = useQueryClient();
  const onSettled = () => qc.invalidateQueries({ queryKey: KEY });
  return {
    invite: useMutation({ mutationFn: (b: InviteInput) => api.invite(b), onSettled }),
    setRoles: useMutation({ mutationFn: ({ userId, roleIds }: { userId: string; roleIds: string[] }) => api.setRoles(userId, roleIds), onSettled }),
    resetRoles: useMutation({ mutationFn: (userId: string) => api.resetRoles(userId), onSettled }),
    deactivate: useMutation({ mutationFn: (userId: string) => api.deactivate(userId), onSettled }),
    reactivate: useMutation({ mutationFn: (userId: string) => api.reactivate(userId), onSettled }),
    createRole: useMutation({ mutationFn: (b: RoleInput) => api.createRole(b), onSettled }),
    updateRole: useMutation({ mutationFn: ({ id, ...b }: Partial<RoleInput> & { id: string }) => api.updateRole(id, b), onSettled }),
    deleteRole: useMutation({ mutationFn: (id: string) => api.deleteRole(id), onSettled }),
  };
}
