import { Module } from '@nestjs/common';
import { AccessController } from './access.controller.js';
import { AccessService } from './access.service.js';
import { ControlPlaneAccessClient } from './control-plane-access.client.js';

/** Tela Acessos: cliente da API de contas e acesso do control plane (chave de produto do Fixer). */
@Module({
  controllers: [AccessController],
  providers: [AccessService, ControlPlaneAccessClient],
})
export class AccessModule {}
