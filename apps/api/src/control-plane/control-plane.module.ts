import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ControlPlaneEventsConsumer } from './control-plane-events.consumer.js';
import { ControlPlaneClient } from './control-plane.client.js';
import { ControlPlaneConfig } from './control-plane.config.js';
import { FeatureGuard } from './feature.guard.js';
import { FiscalPartyService } from './fiscal-party.service.js';
import { LicenseGuard } from './license.guard.js';
import { LicenseService } from './license.service.js';
import { PlanLimits } from './plan-limits.service.js';
import { UsageReporter } from './usage-reporter.service.js';

/**
 * Integração com o control plane da Max Gateway: licença (snapshot assinado), capacidades, consumo, titular fiscal e eventos (licença, acesso dos membros
 * e titulares).
 * Global porque o módulo de acessos usa a licença e as cotas. Importe depois do AuthModule: o LicenseGuard precisa rodar depois dos guards de autenticação.
 */
@Global()
@Module({
  providers: [
    ControlPlaneConfig,
    ControlPlaneClient,
    LicenseService,
    PlanLimits,
    FiscalPartyService,
    UsageReporter,
    ControlPlaneEventsConsumer,
    { provide: APP_GUARD, useClass: LicenseGuard },
    { provide: APP_GUARD, useClass: FeatureGuard },
  ],
  exports: [ControlPlaneConfig, ControlPlaneClient, LicenseService, PlanLimits, FiscalPartyService],
})
export class ControlPlaneModule {}
