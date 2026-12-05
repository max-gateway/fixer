import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { LicenceContractError } from '@max-gateway/tenancy';
import { PrismaService } from '../prisma/prisma.service.js';
import { LicenseService } from './license.service.js';
import { FIXER_NAMESPACE } from '../auth/permissions.catalog.js';

const hasFixerPermission = (access: unknown) =>
  Array.isArray(access) && access.some((a: { namespace?: unknown; grants?: { permissions?: unknown[] }[] }) => a?.namespace === FIXER_NAMESPACE && (a.grants ?? []).some((g) => (g.permissions?.length ?? 0) > 0));

/**
 * Capacidades do Fixer, declaradas no manifesto (`control-plane.manifest.json`, namespace `fixer`). A licença é completa: toda capacidade vem, com o
 * valor do plano ou o padrão do manifesto. Chave ausente ou de tipo errado é ERRO DE CONTRATO (falha fechado), nunca "sem restrição".
 */
export const ENTITLEMENT = {
  /** limit: máximo de pessoas com acesso à oficina. `null` = sem limite. */
  users: 'fixer.users',
  /** limit: máximo de ordens de serviço abertas por mês. `null` = sem limite. */
  ordersPerMonth: 'fixer.service_orders_per_month',
  /** flag: módulo fiscal (notas de compra, precificação, custos, contas a pagar). */
  fiscal: 'fixer.fiscal',
} as const;

/** Métricas de consumo informadas ao control plane (`PUT /v1/usage`): medição, não cota. */
export const USAGE_METRIC = { users: 'users', ordersPerMonth: 'service_orders_per_month' } as const;

/** Início do mês corrente em Brasília (o Brasil não tem horário de verão desde 2019, então -03:00 fixo). */
export function monthStart(now: Date = new Date()): Date {
  const ym = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);
  return new Date(`${ym}-01T00:00:00-03:00`);
}

/**
 * Licença fora do contrato (capacidade ausente ou com tipo errado): falha fechado com 503, não 500 genérico e nunca liberação. A mensagem do
 * `LicenceContractError` do `@max-gateway/tenancy` diz qual chave faltou (manifesto não aplicado no control plane, em geral).
 */
const contractError = (key: string) =>
  new HttpException({ statusCode: 503, error: 'licence_contract', message: new LicenceContractError(key).message, key }, HttpStatus.SERVICE_UNAVAILABLE);

const paymentRequired = (error: string, message: string, extra: object = {}) =>
  new HttpException({ statusCode: 402, error, message, ...extra }, HttpStatus.PAYMENT_REQUIRED);

/**
 * Aplica as capacidades da licença da organização atual (o `LicenseGuard` já barrou quem está sem licença).
 * Os limites são conferidos na hora de criar (leitura e conta são baratas e só rodam quando o plano define o limite).
 * Duas criações simultâneas no último lugar podem passar uma acima: aceitável para um limite comercial, e sem lock global.
 */
@Injectable()
export class PlanLimits {
  constructor(
    private readonly prisma: PrismaService,
    private readonly license: LicenseService,
  ) {}

  /** Cota: número (teto) ou `null` (sem limite). Ausente ou não numérica responde 503 (erro de contrato). */
  async limit(key: string): Promise<number | null> {
    const ents = (await this.license.state()).entitlements;
    const v = Object.hasOwn(ents, key) ? ents[key] : undefined;
    if (v === null || typeof v === 'number') return v;
    throw contractError(key);
  }

  /** Flag da licença. Ausente ou não booleana responde 503 (erro de contrato); `false` responde 402. */
  async assertFeature(key: string): Promise<void> {
    const ents = (await this.license.state()).entitlements;
    const v = Object.hasOwn(ents, key) ? ents[key] : undefined;
    if (typeof v !== 'boolean') throw contractError(key);
    if (!v) {
      throw paymentRequired('feature_not_in_plan', 'Esta funcionalidade não está incluída no seu plano', { feature: key });
    }
  }

  /**
   * Antes de dar acesso ao Fixer a mais alguém (convite, reativação, primeiro papel): quem já tem acesso ocupa assento. A cota é do Fixer
   * (capacidade `fixer.users` do manifesto); quem entra e com que permissão é do control plane.
   */
  async assertActiveUserSlot(): Promise<void> {
    const max = await this.limit(ENTITLEMENT.users);
    if (max === null) return;
    const used = await this.seatsUsed();
    if (used >= max) {
      throw paymentRequired('plan_limit_reached', `Limite de ${max} pessoa(s) do plano atingido`, { limit: ENTITLEMENT.users, max, used });
    }
  }

  /** Para a tela de acessos: quantas pessoas cabem no plano (`max: null` = sem limite). */
  async userSeats(): Promise<{ max: number | null; used: number }> {
    const [max, used] = await Promise.all([this.limit(ENTITLEMENT.users), this.seatsUsed()]);
    return { max, used };
  }

  /** Pessoas ativas da conta com alguma permissão do Fixer (projeção do acesso calculado pelo control plane). */
  private async seatsUsed(): Promise<number> {
    const rows = await this.prisma.orgMembership.findMany({ where: { status: 'active' }, select: { access: true } });
    return rows.filter((r) => hasFixerPermission(r.access)).length;
  }

  async assertOrderSlot(now: Date = new Date()): Promise<void> {
    const max = await this.limit(ENTITLEMENT.ordersPerMonth);
    if (max === null) return;
    const used = await this.prisma.serviceOrder.count({ where: { createdAt: { gte: monthStart(now) } } });
    if (used >= max) {
      throw paymentRequired('plan_limit_reached', `Limite de ${max} ordem(ns) de serviço por mês do plano atingido`, {
        limit: ENTITLEMENT.ordersPerMonth,
        max,
        used,
      });
    }
  }

  /** Consumo atual da organização do contexto, na forma que o control plane recebe. */
  async usage(now: Date = new Date()): Promise<Record<string, number>> {
    const [users, orders] = await Promise.all([
      this.seatsUsed(),
      this.prisma.serviceOrder.count({ where: { createdAt: { gte: monthStart(now) } } }),
    ]);
    return { [USAGE_METRIC.users]: users, [USAGE_METRIC.ordersPerMonth]: orders };
  }
}
