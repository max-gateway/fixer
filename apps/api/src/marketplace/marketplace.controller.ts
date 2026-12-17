import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { RequirePermission } from '../auth/permissions.js';
import { callerOf, type ConnectionsRequest } from '../connections/connections.controller.js';
import { MarketplaceService } from './marketplace.service.js';

const orgOf = (req: ConnectionsRequest): string => {
  const id = req.principal?.tenantId;
  if (!id) throw new Error('Requisição sem organização');
  return id;
};

/**
 * Canal da oficina em cada marketplace (Configurações → Marketplaces), para qualquer marketplace que o serviço da plataforma opere. A organização vem do
 * Principal, nunca do corpo. As contas são conectadas na página Conexões; aqui só se escolhe qual delas a oficina usa, e se pausa ou retoma.
 */
@Controller('marketplace')
export class MarketplaceController {
  constructor(private readonly marketplace: MarketplaceService) {}

  @Get()
  @RequirePermission('marketplace.read')
  overview(@Req() req: ConnectionsRequest) {
    return this.marketplace.overview(orgOf(req));
  }

  @Post('accounts/:id/link')
  @HttpCode(200)
  @RequirePermission('marketplace.manage')
  link(@Param('id', ParseUUIDPipe) id: string, @Req() req: ConnectionsRequest) {
    return this.marketplace.link(callerOf(req), id);
  }

  @Post('channels/:id/pause')
  @HttpCode(200)
  @RequirePermission('marketplace.manage')
  pause(@Param('id', ParseUUIDPipe) id: string, @Req() req: ConnectionsRequest) {
    return this.marketplace.setChannelState(orgOf(req), id, 'pause');
  }

  @Post('channels/:id/resume')
  @HttpCode(200)
  @RequirePermission('marketplace.manage')
  resume(@Param('id', ParseUUIDPipe) id: string, @Req() req: ConnectionsRequest) {
    return this.marketplace.setChannelState(orgOf(req), id, 'resume');
  }
}
