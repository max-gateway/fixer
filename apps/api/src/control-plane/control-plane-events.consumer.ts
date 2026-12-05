import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import amqp, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { z } from 'zod';
import { FixerDirectoryStore } from '../tenancy/fixer-directory.store.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { ControlPlaneConfig } from './control-plane.config.js';
import { FiscalPartyService } from './fiscal-party.service.js';
import { LicenseService } from './license.service.js';

/** Envelope publicado pelo control plane (`mg.control-plane`, routing key `<evento>.v1`). `tenantId` é a organização. */
const Envelope = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  type: z.string().min(1),
  tenantId: z.string().uuid(),
  correlationId: z.string().optional(),
  data: z.record(z.unknown()).default({}),
});
export type ControlPlaneEvent = z.infer<typeof Envelope>;

const BINDINGS = ['subscription.*.v1', 'entitlements.changed.v1', 'identity.member_access.v1', 'organization.parties.changed.v1'];

/** `identity.member_access.v1` (docs/events/control-plane/identity.member_access.v1.json da platform): estado completo do acesso, versão por membro. */
const Grant = z.object({ stores: z.union([z.literal('*'), z.array(z.string().uuid())]), permissions: z.array(z.string().min(1)) });
const MemberAccessData = z.object({
  userId: z.string().uuid(),
  keycloakSub: z.string().min(1).max(128),
  version: z.number().int().min(1),
  status: z.enum(['active', 'disabled']),
  accountRole: z.string().min(1),
  access: z.array(z.object({ namespace: z.string().min(1), grants: z.array(Grant) })),
});
const MAX_ATTEMPTS = 5;
const RETRY_DELAY_MS = 5_000;

/**
 * Mantém o Fixer alinhado ao control plane da Max Gateway (caminho rápido; o sync do diretório `/v2` reconcilia):
 *  - eventos de assinatura e licença DO NOSSO PRODUTO: atualizam a licença com o snapshot assinado, que é a fonte da verdade (o evento só avisa que mudou);
 *  - `identity.member_access`: grava o acesso calculado do membro (ou o tira, se desativado), pela regra de versão do `FixerDirectoryStore`;
 *  - `organization.parties.changed`: esquece os titulares lidos da conta (o titular fiscal é relido no control plane; o cache curto limita as outras instâncias).
 * Contas, membros e acesso nascem no control plane; o Fixer não provisiona papel. Entrega pelo menos uma vez e fora de ordem: tudo aqui é idempotente.
 * Falha reprocessa; esgotadas as tentativas vai para a DLQ.
 */
@Injectable()
export class ControlPlaneEventsConsumer implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ControlPlaneEventsConsumer.name);
  private conn?: ChannelModel;
  private ch?: Channel;
  private stopped = false;
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly cfg: ControlPlaneConfig,
    private readonly license: LicenseService,
    private readonly directory: FixerDirectoryStore,
    private readonly parties: FiscalPartyService,
  ) {}

  onModuleInit(): void {
    if (!this.cfg.enabled) {
      this.logger.log('Integração com o control plane desligada (falta CONTROL_PLANE_URL, CONTROL_PLANE_API_KEY ou RABBITMQ_URL).');
      return;
    }
    void this.connectLoop(); // sem await: RabbitMQ fora do ar não pode impedir a API de subir
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    await this.ch?.close().catch(() => undefined);
    await this.conn?.close().catch(() => undefined);
  }

  private async connectLoop(): Promise<void> {
    for (let delay = 1_000; !this.stopped; delay = Math.min(delay * 2, 30_000)) {
      try {
        await this.connect();
        return;
      } catch (err) {
        this.logger.warn(`RabbitMQ indisponível (${(err as Error).message}); nova tentativa em ${delay} ms`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  private async connect(): Promise<void> {
    const conn = await amqp.connect(this.cfg.rabbitUrl!);
    const ch = await conn.createChannel();
    await ch.assertExchange(this.cfg.exchange, 'topic', { durable: true });
    await ch.assertQueue(`${this.cfg.queue}.dlq`, { durable: true });
    await ch.assertQueue(this.cfg.queue, { durable: true });
    for (const key of BINDINGS) await ch.bindQueue(this.cfg.queue, this.cfg.exchange, key);
    await ch.prefetch(10);
    conn.on('error', (e) => this.logger.warn(`RabbitMQ: ${e.message}`));
    conn.on('close', () => {
      this.conn = this.ch = undefined;
      if (!this.stopped) {
        this.logger.warn('Conexão com o RabbitMQ caiu; reconectando');
        void this.connectLoop();
      }
    });
    await ch.consume(this.cfg.queue, (msg) => msg && void this.onMessage(ch, msg));
    this.conn = conn;
    this.ch = ch;
    this.logger.log(`Consumindo ${this.cfg.exchange} na fila ${this.cfg.queue}.`);
  }

  private async onMessage(ch: Channel, msg: ConsumeMessage): Promise<void> {
    let event: ControlPlaneEvent;
    try {
      event = Envelope.parse(JSON.parse(msg.content.toString()));
    } catch (err) {
      this.logger.error(`Mensagem ilegível para a DLQ: ${(err as Error).message}`);
      ch.sendToQueue(`${this.cfg.queue}.dlq`, msg.content, { persistent: true, headers: { reason: 'envelope inválido' } });
      return ch.ack(msg);
    }
    try {
      await this.handle(event);
      this.attempts.delete(event.id);
      ch.ack(msg);
    } catch (err) {
      const n = (this.attempts.get(event.id) ?? 0) + 1;
      this.logger.error(`Evento ${event.type} (${event.id}) falhou, tentativa ${n}/${MAX_ATTEMPTS}: ${(err as Error).message}`);
      if (n >= MAX_ATTEMPTS) {
        this.attempts.delete(event.id);
        ch.sendToQueue(`${this.cfg.queue}.dlq`, msg.content, { persistent: true, headers: { reason: (err as Error).message.slice(0, 200) } });
        return ch.ack(msg);
      }
      this.attempts.set(event.id, n);
      setTimeout(() => (this.ch === ch ? ch.nack(msg, false, true) : undefined), RETRY_DELAY_MS);
    }
  }

  /** Aplica um evento. Público para teste: não depende do RabbitMQ. */
  async handle(event: ControlPlaneEvent): Promise<'refreshed' | 'member' | 'parties' | 'ignored'> {
    const type = event.type.replace(/\.v\d+$/, '');
    if (type === 'identity.member_access') {
      // Contrato fora do schema lança: reprocessa e vai para a DLQ (nunca grava acesso adivinhado).
      const d = MemberAccessData.parse(event.data);
      if (d.status === 'disabled') await this.directory.removeMember(event.tenantId, d.keycloakSub, d.version);
      else await this.directory.applyAccess({ orgId: event.tenantId, keycloakSub: d.keycloakSub, userId: d.userId, email: null, accountRole: d.accountRole, access: d.access, version: d.version });
      return 'member';
    }
    if (type === 'organization.parties.changed') {
      this.parties.invalidate(event.tenantId);
      return 'parties';
    }
    if (event.data.product !== this.cfg.product) return 'ignored';
    if (type.startsWith('subscription.') || type === 'entitlements.changed') {
      await TenantContext.run(event.tenantId, () => this.license.refresh());
      return 'refreshed';
    }
    return 'ignored';
  }
}

