import { Module } from '@nestjs/common';
import { ConnectionsConfig, MarketplaceConfig } from './marketplace.config.js';
import { MarketplaceController } from './marketplace.controller.js';
import { buildMarketplaceAccounts, MARKETPLACE_ACCOUNTS, MarketplaceService } from './marketplace.service.js';

/** Contas de marketplace da oficina: o pacote compartilhado ligado ao connections (contas e apps) e ao marketplace (canais), da plataforma. */
@Module({
  controllers: [MarketplaceController],
  providers: [
    MarketplaceConfig,
    ConnectionsConfig,
    { provide: MARKETPLACE_ACCOUNTS, useFactory: (mk: MarketplaceConfig, cx: ConnectionsConfig) => buildMarketplaceAccounts(mk, cx), inject: [MarketplaceConfig, ConnectionsConfig] },
    MarketplaceService,
  ],
})
export class MarketplaceModule {}
