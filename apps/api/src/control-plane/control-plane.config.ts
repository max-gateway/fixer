import { Injectable } from '@nestjs/common';

/**
 * Integração com o control plane da Max Gateway: dono da conta, das pessoas, do acesso e da licença. Sem URL, chave e RabbitMQ a integração fica
 * desligada e o Fixer FECHA: sem licença conhecida o modo é `none` e ninguém entra (não existe mais instalação sem control plane).
 */
@Injectable()
export class ControlPlaneConfig {
  readonly url?: string;
  /** Chave de API do control plane com escopo `product`. */
  readonly apiKey?: string;
  readonly rabbitUrl?: string;
  readonly exchange: string;
  readonly queue: string;
  /** Chave do produto no catálogo do control plane. */
  readonly product: string;
  /** `iss` esperado nos snapshots de licença. */
  readonly issuer: string;

  constructor() {
    const e = process.env;
    this.url = e.CONTROL_PLANE_URL?.replace(/\/+$/, '') || undefined;
    this.apiKey = e.CONTROL_PLANE_API_KEY || undefined;
    this.rabbitUrl = e.RABBITMQ_URL || undefined;
    this.exchange = e.CONTROL_PLANE_EXCHANGE || 'mg.control-plane';
    this.queue = e.CONTROL_PLANE_QUEUE || 'fixer.control-plane';
    this.product = e.CONTROL_PLANE_PRODUCT || 'fixer';
    this.issuer = e.CONTROL_PLANE_ISSUER || 'max-gateway-control-plane';
  }

  get enabled(): boolean {
    return Boolean(this.url && this.apiKey && this.rabbitUrl);
  }
}
