import { z } from 'zod';

const uuid = z.string().uuid();
const permissions = z.array(z.string().trim().min(1).max(64)).min(1, 'Escolha ao menos uma permissão').max(256);

/** Id da pessoa ou do papel no control plane (vai na URL do control plane: só UUID). */
export const IdParam = uuid;

export const InviteSchema = z.object({
  email: z.string({ required_error: 'Informe o e-mail' }).trim().toLowerCase().email('E-mail inválido').max(254),
  name: z.string().trim().min(2).max(200).optional(),
  roleIds: z.array(uuid).min(1, 'Escolha ao menos um papel').max(20),
});
export type InviteInput = z.infer<typeof InviteSchema>;

export const SetRolesSchema = z.object({ roleIds: z.array(uuid).max(20) });

export const CreateRoleSchema = z.object({
  name: z.string({ required_error: 'Informe o nome do papel' }).trim().min(1).max(120),
  description: z.string().trim().max(500).optional().nullable(),
  permissions,
});
export type CreateRoleInput = z.infer<typeof CreateRoleSchema>;

export const UpdateRoleSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional().nullable(),
    permissions: permissions.optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined || v.permissions !== undefined, 'Nada para alterar');
export type UpdateRoleInput = z.infer<typeof UpdateRoleSchema>;
