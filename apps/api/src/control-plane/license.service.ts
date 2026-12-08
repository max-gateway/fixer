import { Injectable, Logger } from '@nestjs/common';
import type { AccessMode } from '@max-gateway/tenancy';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { ControlPlaneClient } from './control-plane.client.js';

export type { AccessMode };
/** Capacidades do namespace `fixer` na licença: flag (boolean) ou cota (número = teto, `null` = sem limite). */
export type Entitlements = Readonly<Record<string, boolean | number | null>>;
export interface LicenseState {
  mode: AccessMode;
  /** Licença COMPLETA do control plane (toda capacidade registrada vem). Vazio só quando não há licença (`mode: none`). */
  entitlements: Entitlements;
}

const TTL_MS = 30_000;
const NO_LICENSE: LicenseState = Object.freeze({ mode: 'none', entitlements: Object.freeze({}) });

/**
 * Licença da organização atual: o último snapshot ASSINADO do control plane, gravado quando ele avisa (evento) e lido com cache curto por réplica.
 * O modo chega calculado pelo control plane (assinatura × conta × prazo da janela somente leitura, que ele mesmo anuncia ao fechar): o Fixer não
 * refaz prazo nem regra. Sem licença conhecida o modo é `none` (fecha). Se o control plane cair, vale a última situação gravada.
 */
@Injectable()
export class LicenseService {
  private readonly logger = new Logger(LicenseService.name);
  private readonly cache = new Map<string, { state: LicenseState; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: ControlPlaneClient,
  ) {}

  /**
   * Reconciliação pelo sync do diretório: o `/v2` traz o modo da conta no produto, calculado pela mesma regra da licença. Se a licença gravada não existe ou
   * tem outro modo (evento perdido), busca o snapshot assinado de novo. Falha só é registrada: o próximo ciclo do sync tenta outra vez, e a licença gravada
   * (ou a falta dela, que fecha) continua valendo.
   */
  async reconcile(orgId: string, directoryMode: AccessMode): Promise<void> {
    await TenantContext.run(orgId, async () => {
      const row = await this.prisma.orgLicense.findUnique({ where: { orgId }, select: { mode: true } });
      if ((row?.mode ?? 'none') === directoryMode) return;
      try {
        await this.refresh();
      } catch (err) {
        this.logger.warn(`Licença da organização ${orgId} não reconciliada (${(err as Error).message}); nova tentativa no próximo sync`);
      }
    });
  }

  /** Modo de acesso efetivo da organização do contexto. */
  async mode(now: Date = new Date()): Promise<AccessMode> {
    return (await this.state(now)).mode;
  }

  /** Modo e capacidades da organização do contexto, com cache curto. */
  async state(now: Date = new Date()): Promise<LicenseState> {
    const orgId = TenantContext.require();
    const hit = this.cache.get(orgId);
    if (hit && now.getTime() - hit.at < TTL_MS) return hit.state;
    const row = await this.prisma.orgLicense.findUnique({ where: { orgId }, select: { mode: true, entitlements: true } });
    const state: LicenseState = row ? { mode: row.mode as AccessMode, entitlements: (row.entitlements ?? {}) as Entitlements } : NO_LICENSE;
    this.cache.set(orgId, { state, at: now.getTime() });
    return state;
  }

  /** Busca o snapshot no control plane e grava. Sem assinatura neste produto: apaga a licença conhecida (modo `none`). */
  async refresh(): Promise<void> {
    const orgId = TenantContext.require();
    const snap = await this.client.snapshot(orgId);
    if (!snap) {
      await this.prisma.orgLicense.deleteMany({});
    } else {
      const data = { mode: snap.mode, version: snap.version, entitlements: snap.ent, refreshedAt: new Date() };
      // Atômico: o INSERT ignora quem já existe (dois eventos simultâneos não colidem) e o UPDATE só vale se a versão não
      // regride, então um evento atrasado nunca sobrescreve um estado mais novo (a versão só cresce).
      await this.prisma.orgLicense.createMany({ data: [data], skipDuplicates: true });
      await this.prisma.orgLicense.updateMany({ where: { orgId, version: { lte: snap.version } }, data });
    }
    this.cache.delete(orgId);
  }
}
