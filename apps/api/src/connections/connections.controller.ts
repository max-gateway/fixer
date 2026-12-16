import { Body, Controller, Delete, Get, HttpCode, HttpException, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req, ServiceUnavailableException } from '@nestjs/common';
import { ConnectionsError, type Caller, type ConnectionsManagement } from '@max-gateway/connections-client';
import { z } from 'zod';
import { RequirePermission } from '../auth/permissions.js';
import { parse } from '../common/parse.js';
import type { ConnectionsPageConfig } from './connections.config.js';

/** O cliente de gestão do `connections` e a configuração; `null` quando o ambiente não aponta para o serviço. */
export const CONNECTIONS_PAGE = Symbol('CONNECTIONS_PAGE');
export interface ConnectionsPage {
  management: ConnectionsManagement;
  config: ConnectionsPageConfig;
}

export interface ConnectionsRequest {
  principal?: { tenantId?: string };
  headers?: Record<string, string | string[] | undefined>;
}

/** A oficina do Principal (nunca do corpo) e o token da pessoa, como veio no cabeçalho. */
export function callerOf(req: ConnectionsRequest): Caller {
  const orgId = req.principal?.tenantId;
  if (!orgId) throw new Error('Requisição sem organização');
  const header = String(req.headers?.authorization ?? '');
  const token = /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, '').trim() : '';
  if (!token) throw new Error('Requisição sem token');
  return { orgId, token };
}

/** Erro do serviço → resposta à pessoa. Recusas de regra (4xx) levam a mensagem do serviço, escrita para pessoas; o resto vira indisponibilidade. */
export function toHttpException(err: unknown): HttpException {
  if (err instanceof HttpException) return err;
  if (err instanceof ConnectionsError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 429) {
    return new HttpException({ message: err.status === 404 ? 'Não encontrado.' : err.message, code: err.code }, err.status);
  }
  return new HttpException({ message: 'O serviço de conexões está indisponível. Tente de novo em instantes.' }, 503);
}

const Slug = z.string().regex(/^[a-z][a-z0-9]{1,31}$/, 'Conector inválido');
const ClientId = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/i, 'Uso inválido');
const Fields = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/, 'Campo inválido'), z.string().trim().max(4096));
const Version = z.coerce.number({ invalid_type_error: 'Informe a versão da conta' }).int().min(0);
const Connect = z
  .object({
    connector: Slug,
    label: z.string().trim().min(1, 'Dê um nome à conta').max(80, 'O nome da conta é grande demais'),
    uses: z.array(ClientId).min(1, 'Confirme ao menos um uso da conta').max(16),
    appId: z.string().uuid().optional(),
  })
  .strict();

/**
 * Página Conexões da oficina (Configurações → Conexões): o catálogo de conectores que a plataforma oferece, para qualquer conector (não só marketplace). A API
 * repassa as ações da pessoa ao `connections` com o token dela e a organização do Principal. Token e segredo de conta externa nunca passam por aqui.
 */
@Controller('connections')
export class ConnectionsController {
  constructor(@Inject(CONNECTIONS_PAGE) private readonly page: ConnectionsPage | null) {}

  private async run<T>(fn: (m: ConnectionsManagement, page: ConnectionsPage) => Promise<T>): Promise<T> {
    if (!this.page) throw new ServiceUnavailableException('Conexões não está configurado neste ambiente.');
    try {
      return await fn(this.page.management, this.page);
    } catch (err) {
      throw toHttpException(err);
    }
  }

  @Get()
  @RequirePermission('connections.read')
  async overview(@Req() req: ConnectionsRequest) {
    if (!this.page) return { enabled: false, categories: [], items: [], authorizationOutcomes: {}, accounts: [], apps: [], conditions: [] };
    const who = callerOf(req);
    return this.run(async (m) => {
      const [catalog, accounts, apps, conditions] = await Promise.all([m.catalog(who), m.accounts(who), m.apps(who), m.conditions(who)]);
      return { enabled: true, ...catalog!.catalog, accounts: accounts.filter((a) => a.state !== 'revoked'), apps, conditions };
    });
  }

  /** Conecta: `uses` são os usos que a pessoa confirmou. No OAuth devolve a URL de autorização; na credencial preenchida, os campos a enviar. */
  @Post('accounts')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  connect(@Body() body: unknown, @Req() req: ConnectionsRequest) {
    const input = parse(Connect, body);
    const who = callerOf(req);
    return this.run(async (m, { config }) => {
      await m.ensureReturnUrl(who, config.returnUrl);
      return m.connect(who, { ...input, returnUrl: config.returnUrl });
    });
  }

  @Post('accounts/:id/reauthorize')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  reauthorize(@Param('id', ParseUUIDPipe) id: string, @Body() body: { version?: unknown }, @Req() req: ConnectionsRequest) {
    const version = parse(Version, body?.version);
    const who = callerOf(req);
    return this.run(async (m, { config }) => {
      await m.ensureReturnUrl(who, config.returnUrl);
      return m.reauthorize(who, id, version, config.returnUrl);
    });
  }

  @Post('accounts/:id/credential')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  sendCredential(@Param('id', ParseUUIDPipe) id: string, @Body() body: { version?: unknown; fields?: unknown }, @Req() req: ConnectionsRequest) {
    const version = parse(Version, body?.version);
    const fields = parse(Fields, body?.fields);
    const who = callerOf(req);
    return this.run((m) => m.sendCredential(who, id, version, fields));
  }

  @Delete('accounts/:id')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  revoke(@Param('id', ParseUUIDPipe) id: string, @Query('version') version: string, @Req() req: ConnectionsRequest) {
    const v = parse(Version, version);
    const who = callerOf(req);
    return this.run((m) => m.revoke(who, id, v));
  }

  @Get('accounts/:id/uses')
  @RequirePermission('connections.read')
  uses(@Param('id', ParseUUIDPipe) id: string, @Req() req: ConnectionsRequest) {
    const who = callerOf(req);
    return this.run((m) => m.uses(who, id));
  }

  @Post('accounts/:id/uses')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  enableUse(@Param('id', ParseUUIDPipe) id: string, @Body() body: { use?: unknown }, @Req() req: ConnectionsRequest) {
    const use = parse(ClientId, body?.use);
    const who = callerOf(req);
    return this.run((m) => m.enableUse(who, id, use));
  }

  @Delete('accounts/:id/uses/:use')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  declineUse(@Param('id', ParseUUIDPipe) id: string, @Param('use') use: string, @Req() req: ConnectionsRequest) {
    const clientId = parse(ClientId, use);
    const who = callerOf(req);
    return this.run((m) => m.declineUse(who, id, clientId));
  }

  /** App próprio da oficina para o conector (onde o conector admite): troca o segredo do ativo ou cadastra um. */
  @Put('apps/:connector')
  @RequirePermission('connections.manage')
  saveApp(@Param('connector') connector: string, @Body() body: { fields?: unknown }, @Req() req: ConnectionsRequest) {
    const slug = parse(Slug, connector);
    const fields = parse(Fields, body?.fields);
    const who = callerOf(req);
    return this.run(async (m) => {
      const current = (await m.apps(who)).find((a) => a.connector === slug && a.source === 'organization' && a.status === 'active');
      if (current) return m.rotateAppSecret(who, current.id, current.version, fields);
      return m.createApp(who, { connector: slug, label: `${slug}-${Date.now().toString(36)}`, fields });
    });
  }
}
