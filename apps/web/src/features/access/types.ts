// Contrato da API de acessos (apps/api/src/access). Só tipos: nada aqui depende de React ou do Next.
// A API é cliente do control plane: pessoas, papéis e atribuições vivem lá; `userId` é o id da pessoa no control plane.

/**
 * `active`: entrou e tem acesso ao Fixer · `invited`: ainda não criou o login · `unlinked`: está na conta, sem papel no Fixer ·
 * `inactive`: desativada na conta.
 */
export type MemberStatus = 'active' | 'invited' | 'unlinked' | 'inactive';

export type Member = {
  userId: string;
  name: string;
  email: string;
  /** Papel na CONTA (owner, admin, member, billing). */
  accountRole: string;
  status: MemberStatus;
  roleIds: string[];
  /** `default`: segue o padrão do papel da conta; `explicit`: tem papéis atribuídos no Fixer. */
  rolesSource: 'default' | 'explicit';
  isSelf: boolean;
  isManager: boolean;
};

export type Seats = { max: number | null; used: number };

export type MembersResponse = { members: Member[]; seats: Seats };

export type Role = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  /** Papel de sistema (do manifesto do Fixer): não se edita nem se apaga. */
  isSystem: boolean;
  deprecated: boolean;
  permissions: string[];
  memberCount: number;
};

export type CatalogPermission = { key: string; label: string; risk: 'high' | null };
export type CatalogGroup = { key: string; label: string; description: string; permissions: CatalogPermission[] };
export type Catalog = { groups: CatalogGroup[] };

export type Me = { userId: string; permissions: string[] };

export type InviteInput = { email: string; name?: string; roleIds: string[] };
/** `identity`: situação da criação do login no control plane (`pending` até a pessoa definir a senha). */
export type InviteResult = { userId: string; identity: string };
export type RoleInput = { name: string; description?: string | null; permissions: string[] };

/** Tudo que a tela precisa para abrir (buscado no servidor, depois mantido pelo React Query). */
export type AccessInitial = { me: Me; catalog: Catalog; roles: Role[]; members: MembersResponse };
