import { SetMetadata } from '@nestjs/common';

export const REQUIRED_PERMISSION = 'requiredPermission';

/**
 * Exige a permissão do manifesto do Fixer (`control-plane.manifest.json`), calculada pelo control plane para a pessoa nesta conta. Opt-in por rota;
 * o `PermissionGuard` falha fechado: sem a permissão, 403.
 */
export const RequirePermission = (key: string) => SetMetadata(REQUIRED_PERMISSION, key);
