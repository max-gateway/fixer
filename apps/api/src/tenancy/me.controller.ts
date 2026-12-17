import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { Public } from '../auth/auth.decorators.js';
import { AuthService } from '../auth/auth.service.js';
import { SystemPrismaService } from '../prisma/system-prisma.service.js';
import { FixerTenantDirectory } from './fixer-tenant-directory.js';

/**
 * Rotas do próprio usuário que NÃO dependem de uma organização escolhida. Ficam fora do `TenantMiddleware` (quem participa de
 * várias oficinas e ainda não escolheu receberia 400) e validam o token aqui mesmo.
 */
@Public()
@Controller('me')
export class MeController {
  constructor(
    private readonly auth: AuthService,
    private readonly system: SystemPrismaService,
    private readonly directory: FixerTenantDirectory,
  ) {}

  /**
   * As organizações em que o usuário ENTRA (acesso calculado pelo control plane e licença com modo `full` ou `readonly`), com o nome de cada uma, para o
   * seletor de oficina da web. Usa o cliente de sistema porque nenhuma organização está no contexto. O claim `organization` do token nunca concede nem lista nada.
   */
  @Get('organizations')
  async organizations(@Headers('authorization') authorization?: string) {
    const [scheme, token] = (authorization ?? '').split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) throw new UnauthorizedException('Token ausente');
    const payload = await this.auth.verify(token);

    if (!payload.sub) throw new UnauthorizedException('Token sem sub');
    const ids = [...new Set((await this.directory.accessOf(payload.sub)).map((a) => a.orgId))];
    const profiles = ids.length ? await this.system.orgProfile.findMany({ where: { orgId: { in: ids } }, select: { orgId: true, slug: true, name: true } }) : [];
    const byId = new Map(profiles.map((p) => [p.orgId, p]));
    return {
      organizations: ids.map((id) => {
        const p = byId.get(id);
        return { id, name: p?.name ?? p?.slug ?? null, slug: p?.slug ?? null };
      }),
    };
  }
}
