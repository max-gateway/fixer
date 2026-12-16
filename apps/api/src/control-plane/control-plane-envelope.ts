import { z } from 'zod';

/**
 * Envelope publicado pelo control plane (`mg.control-plane`, routing key `<evento>.v1`): CloudEvents 1.0 (docs/specs/event-bus.md §4 da plataforma). Lê SÓ o
 * formato novo (corte único com o emissor, decisão do dono de 09/12/2026): o antigo `{ id, type, tenantId, ... }` vai para a DLQ. `tenantid` é a organização;
 * evento de plataforma (`_platform`) não é de nenhuma organização e este serviço não o usa.
 */
export const Envelope = z.object({
  specversion: z.literal('1.0'),
  id: z.string().uuid(),
  source: z.string().min(1),
  type: z.string().min(1),
  tenantid: z.string().uuid(),
  correlationid: z.string().optional(),
  data: z.record(z.unknown()).default({}),
});
export type ControlPlaneEvent = z.infer<typeof Envelope>;
