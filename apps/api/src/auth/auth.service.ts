import { verifyToken } from '@max-gateway/auth';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, type JWTPayload } from 'jose';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { AuthConfig } from './auth.config.js';
import type { AuthUser } from './auth.decorators.js';

@Injectable()
export class AuthService {
  private readonly jwks;
  /** Relógio da validação do token; só os vetores de conformidade o trocam (data fixa). */
  private readonly now = (): Date => new Date();

  constructor(
    private readonly config: AuthConfig,
    private readonly prisma: PrismaService,
  ) {
    // jose faz cache das chaves e refaz o fetch quando aparece um kid novo.
    this.jwks = createRemoteJWKSet(config.jwksUrl);
  }

  /**
   * Valida assinatura, emissor, audiência desta API e validade (vida ≤ 15 min, `iat` obrigatório), pelo `@max-gateway/auth`.
   * Não toca no banco (usado antes de saber a organização). A recusa não diz o motivo.
   */
  async verify(token: string): Promise<JWTPayload> {
    try {
      return await verifyToken(token, this.jwks, { issuer: this.config.issuer, audience: this.config.audience }, this.now);
    } catch {
      throw new UnauthorizedException('Token inválido');
    }
  }

  /**
   * Para quem já resolveu a identidade (o `TenantMiddleware`): grava o registro de domínio da pessoa na organização do contexto e devolve o usuário com as
   * permissões calculadas pelo control plane (`principal.scopes`). Quem entra e com que permissão não se decide aqui.
   */
  async authenticatePayload(payload: JWTPayload, permissions: readonly string[]): Promise<AuthUser> {
    return { ...(await this.syncUser(payload)), permissions };
  }

  private async syncUser(payload: JWTPayload): Promise<Omit<AuthUser, 'permissions'>> {
    const keycloakId = payload.sub;
    const email = typeof payload.email === 'string' ? payload.email : undefined;
    if (!keycloakId || !email) {
      throw new UnauthorizedException('Token sem sub/email (verifique os scopes do client)');
    }
    const name =
      typeof payload.name === 'string' && payload.name
        ? payload.name
        : typeof payload.preferred_username === 'string'
          ? payload.preferred_username
          : email;

    // Registro de domínio (autor da OS, de pagamentos etc.): nome e e-mail vêm do token a cada login. É POR ORGANIZAÇÃO (a mesma pessoa em duas
    // oficinas tem duas linhas). O acesso NÃO vem daqui: chegou até aqui quem o control plane deixou entrar nesta conta.
    const orgId = TenantContext.require();
    const user = await this.prisma.user.upsert({
      where: { orgId_keycloakId: { orgId, keycloakId } },
      create: { keycloakId, email, name, lastSeenAt: new Date() },
      update: { email, name, lastSeenAt: new Date() },
    });
    return { id: user.id, keycloakId, name: user.name, email: user.email };
  }
}
