import { Module } from '@nestjs/common';
import { ConnectionsModule } from '../connections/connections.module.js';
import { MarketplaceConfig } from './marketplace.config.js';
import { MarketplaceController } from './marketplace.controller.js';
import { buildMarketplaceHttp, MARKETPLACE_HTTP, MarketplaceService } from './marketplace.service.js';

/** Canal da oficina nos marketplaces: o `marketplace` da plataforma (client `fixer-marketplace`) e as contas do `connections` (token da pessoa). */
@Module({
  imports: [ConnectionsModule],
  controllers: [MarketplaceController],
  providers: [MarketplaceConfig, { provide: MARKETPLACE_HTTP, useFactory: (mk: MarketplaceConfig) => buildMarketplaceHttp(mk), inject: [MarketplaceConfig] }, MarketplaceService],
})
export class MarketplaceModule {}
