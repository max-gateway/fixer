// Valida o control-plane.manifest.json pela regra ÚNICA do registro (`@max-gateway/tenancy/manifest`): a mesma que o control plane aplica ao receber.
// Uso: npm run check:manifest (`@max-gateway/tenancy` é dependência de desenvolvimento).
import { readFileSync } from 'node:fs';

const { parseManifestFile } = await import('@max-gateway/tenancy/manifest');
const raw = JSON.parse(readFileSync(new URL('../control-plane.manifest.json', import.meta.url), 'utf8'));
const { namespaces, problems } = parseManifestFile(raw);
if (problems.length) {
  for (const p of problems) console.error(`${p.path}: ${p.message}`);
  process.exit(1);
}
const owners = Object.values(namespaces).map((m) => `${m.owner.kind}:${m.owner.name}`);
if (owners.some((o) => o !== 'product:fixer')) {
  console.error(`dono inesperado: ${owners.join(', ')} (o Fixer só declara namespaces do produto fixer)`);
  process.exit(1);
}
console.log(`manifesto ok: ${Object.keys(namespaces).join(', ')}`);
