import { Module } from '@nestjs/common';
import { ConnectionsClient, MarketplaceClient } from './marketplace.client.js';
import { ConnectionsConfig, MarketplaceConfig } from './marketplace.config.js';
import { MarketplaceController } from './marketplace.controller.js';
import { MarketplaceService } from './marketplace.service.js';

/** Contas de marketplace da oficina: o connections (contas e apps) e o marketplace (canais), da plataforma. */
@Module({
  controllers: [MarketplaceController],
  providers: [MarketplaceConfig, ConnectionsConfig, MarketplaceClient, ConnectionsClient, MarketplaceService],
})
export class MarketplaceModule {}
