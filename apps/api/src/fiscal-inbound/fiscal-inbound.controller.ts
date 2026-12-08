import { Body, Controller, Delete, Get, Patch, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, type AuthUser } from '../auth/auth.decorators.js';
import { RequireFeature } from '../control-plane/feature.guard.js';
import { ENTITLEMENT } from '../control-plane/plan-limits.service.js';
import { RequirePermission } from '../auth/permissions.js';
import { parse } from '../common/parse.js';
import { CredentialService, CompanySchema, FlagsSchema, InspectCredentialSchema, UploadCredentialSchema } from './credentials/credential.service.js';

const actor = (user: AuthUser, req: Request) => ({ id: user.id, ip: req.ip });

@RequireFeature(ENTITLEMENT.fiscal)
@Controller('fiscal')
export class FiscalInboundController {
  constructor(private readonly credentials: CredentialService) {}

  @Get('status')
  @RequirePermission('invoices.read')
  status() {
    return this.credentials.status();
  }

  /**
   * Alerta de vencimento do certificado para o banner da área interna. Só quem pode renovar (`fiscal.manage`) o vê;
   * `alert: null` = nada a avisar (objeto, e não `null` puro, para o corpo nunca vir vazio).
   */
  @Get('certificate-alert')
  @RequirePermission('fiscal.manage')
  async certificateAlert() {
    return { alert: await this.credentials.expiryAlert() };
  }

  /**
   * Empresa da oficina para a importação de NF-e: o titular escolhido (CNPJ e razão social do control plane) e a UF. `PUT` escolhe o titular
   * (`{ partyId }`). Rota própria (`company`) porque `fiscal/settings` pertence ao módulo fiscal-settings (NFS-e/preço por hora).
   */
  @Get('company')
  @RequirePermission('invoices.read')
  company() {
    return this.credentials.getSettings();
  }

  @Put('company')
  @RequirePermission('fiscal.manage')
  selectCompany(@Body() body: unknown, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.credentials.selectCompany(parse(CompanySchema, body), actor(user, req));
  }

  @Post('credentials/inspect')
  @RequirePermission('fiscal.manage')
  inspect(@Body() body: unknown) {
    return this.credentials.inspect(parse(InspectCredentialSchema, body));
  }

  @Post('credentials')
  @RequirePermission('fiscal.manage')
  upload(@Body() body: unknown, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.credentials.upload(parse(UploadCredentialSchema, body), actor(user, req));
  }

  @Patch('credentials')
  @RequirePermission('fiscal.manage')
  updateFlags(@Body() body: unknown, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.credentials.updateFlags(parse(FlagsSchema, body), actor(user, req));
  }

  @Delete('credentials')
  @RequirePermission('fiscal.manage')
  remove(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.credentials.remove(actor(user, req));
  }
}
