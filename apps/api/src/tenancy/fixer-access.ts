import { readFileSync } from 'node:fs';
import type { AcceptedNamespace } from '@max-gateway/auth';
import { FIXER_NAMESPACE, MANIFEST_URL } from '../auth/permissions.catalog.js';

/**
 * Namespaces que o Fixer aceita no `@max-gateway/auth` (`accepts`), lidos do PRÓPRIO manifesto (o mesmo que o deploy aplica no control plane): a permissão que
 * conta é a que o dono declara, com o efeito dele (`readonly` tira as de escrita). Sem papel em código. O Fixer não tem lojas: nenhuma permissão é por loja.
 */
export function acceptedNamespaces(raw: unknown = JSON.parse(readFileSync(MANIFEST_URL, 'utf8'))): Readonly<Record<string, AcceptedNamespace>> {
  const namespaces = (raw as { namespaces?: Record<string, { permissions?: unknown }> })?.namespaces;
  if (!namespaces || typeof namespaces !== 'object') throw new Error('control-plane.manifest.json sem "namespaces"');
  const out: Record<string, AcceptedNamespace> = {};
  for (const [ns, m] of Object.entries(namespaces)) {
    if (!Array.isArray(m?.permissions) || m.permissions.length === 0) throw new Error(`manifesto: ${ns} sem permissões`);
    out[ns] = {
      permissions: m.permissions.map((p: { key?: unknown; effect?: unknown; storeScoped?: unknown }, i: number) => {
        if (typeof p?.key !== 'string' || !p.key) throw new Error(`manifesto: ${ns}.permissions.${i}.key`);
        if (p.effect !== 'read' && p.effect !== 'write') throw new Error(`manifesto: ${ns}.permissions.${i}.effect`);
        if (p.storeScoped === true) throw new Error(`manifesto: ${ns}.permissions.${i} por loja (o Fixer não tem lojas)`);
        return { key: p.key, effect: p.effect, storeScoped: false };
      }),
    };
  }
  if (!out[FIXER_NAMESPACE]) throw new Error(`manifesto sem o namespace ${FIXER_NAMESPACE}`);
  return Object.freeze(out);
}
