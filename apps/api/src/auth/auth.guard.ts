import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC } from './auth.decorators.js';
import { AuthService } from './auth.service.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) {
      return true;
    }
    const req = ctx.switchToHttp().getRequest();
    // O TenantMiddleware validou o token, resolveu a conta e as permissões (`principal`) e abriu a organização da requisição. Sem isso não há usuário.
    if (!req.jwt || !req.principal) throw new UnauthorizedException('Token ausente');
    req.user = await this.auth.authenticatePayload(req.jwt, req.principal.scopes ?? []);
    return true;
  }
}
