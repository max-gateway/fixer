import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthUser } from './auth.decorators.js';
import { REQUIRED_PERMISSION } from './permissions.js';

/**
 * Roda depois do AuthGuard (que preenche `req.user`). Rotas sem @RequirePermission passam direto. A permissão vem do acesso calculado pelo control plane
 * (`principal.scopes`, já sem as de escrita no modo `readonly`): falha fechado, sem a permissão é 403.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const key = this.reflector.getAllAndOverride<string | undefined>(REQUIRED_PERMISSION, [ctx.getHandler(), ctx.getClass()]);
    if (!key) return true;
    const user = ctx.switchToHttp().getRequest().user as AuthUser | undefined;
    if (!user?.permissions?.includes(key)) throw new ForbiddenException(`Sem permissão: ${key}`);
    return true;
  }
}
