import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Envelope } from './control-plane-envelope.js';

const org = randomUUID();
const ce = { specversion: '1.0', id: randomUUID(), source: 'control-plane/api', type: 'organization.created.v1', time: new Date().toISOString(), tenantid: org, data: { slug: 'x' } };

describe('envelope do control plane (CloudEvents, F4 do barramento)', () => {
  it('lê o CloudEvents e devolve a organização em tenantid', () => {
    expect(Envelope.parse(ce)).toMatchObject({ type: 'organization.created.v1', tenantid: org, data: { slug: 'x' } });
  });

  it('o formato antigo é recusado (vai para a DLQ no consumidor)', () => {
    const old = { id: 7, type: 'organization.created.v1', tenantId: org, correlationId: 'c', occurredAt: new Date().toISOString(), data: {} };
    expect(Envelope.safeParse(old).success).toBe(false);
  });

  it('evento de plataforma (_platform) não é de organização: recusado', () => {
    expect(Envelope.safeParse({ ...ce, tenantid: '_platform' }).success).toBe(false);
  });
});
