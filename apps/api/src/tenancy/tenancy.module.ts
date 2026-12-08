import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformCatalogConfig } from '../catalog-platform/platform-catalog.config.js';
import { DirectorySyncService } from './directory-sync.service.js';
import { FixerDirectoryStore } from './fixer-directory.store.js';
import { LicenseService } from '../control-plane/license.service.js';
import { SystemPrismaService } from '../prisma/system-prisma.service.js';
import { FixerTenantDirectory } from './fixer-tenant-directory.js';
import { MeController } from './me.controller.js';
import { PortalTenantMiddleware, TenantMiddleware } from './tenant.middleware.js';
import { TenantDirectory } from './tenant-directory.service.js';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [MeController],
  providers: [
    TenantDirectory,
    {
      provide: FixerDirectoryStore,
      useFactory: (system: SystemPrismaService, licence: LicenseService) => new FixerDirectoryStore(system, licence),
      inject: [SystemPrismaService, LicenseService],
    },
    DirectorySyncService,
    PlatformCatalogConfig,
    FixerTenantDirectory,
    TenantMiddleware,
    PortalTenantMiddleware,
  ],
  exports: [TenantDirectory, DirectorySyncService, FixerTenantDirectory, FixerDirectoryStore],
})
export class TenancyModule {}
