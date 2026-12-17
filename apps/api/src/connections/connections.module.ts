import { Module } from '@nestjs/common';
import { ConnectionsManagement } from '@max-gateway/connections-client';
import { ConnectionsPageConfig } from './connections.config.js';
import { CONNECTIONS_PAGE, ConnectionsController, type ConnectionsPage } from './connections.controller.js';

export function buildConnectionsPage(config: ConnectionsPageConfig): ConnectionsPage | null {
  if (!config.enabled) return null;
  return { config, management: new ConnectionsManagement({ baseUrl: config.baseUrl, timeoutMs: config.timeoutMs }) };
}

/** Página Conexões: o cliente de gestão do `connections` da plataforma, chamado com o token da pessoa. */
@Module({
  controllers: [ConnectionsController],
  providers: [ConnectionsPageConfig, { provide: CONNECTIONS_PAGE, useFactory: buildConnectionsPage, inject: [ConnectionsPageConfig] }],
  exports: [CONNECTIONS_PAGE],
})
export class ConnectionsModule {}
