import { readFileSync } from 'node:fs';

/**
 * Permissões do Fixer. FONTE ÚNICA: o manifesto `control-plane.manifest.json` (namespace `fixer`), que o control plane registra e com o qual calcula o acesso
 * de cada pessoa (spec control-plane-contas-e-acesso, F5.8). Aqui só se lê o manifesto e se acrescenta o que é de TELA: o grupo (prefixo da chave) e o
 * destaque de risco. Rota nova com `@RequirePermission` → declare a permissão no manifesto (o teste de paridade aponta se faltar algo aqui).
 */
export interface PermissionDef {
  key: string;
  label: string;
  effect: 'read' | 'write';
  group: PermissionGroup;
  risk?: 'high';
}

export type PermissionGroup = 'fiscal' | 'invoices' | 'pricing' | 'payables' | 'learning' | 'access' | 'catalog' | 'workforce' | 'marketplace' | 'connections';

/** Namespace do Fixer no control plane. */
export const FIXER_NAMESPACE = 'fixer';

/** Caminho do manifesto: a mesma profundidade em `src/auth` e em `dist/auth`. */
export const MANIFEST_URL = new URL('../../control-plane.manifest.json', import.meta.url);

/** Ordem e nome dos grupos na tela. */
export const PERMISSION_GROUPS: readonly { key: PermissionGroup; label: string; description: string }[] = [
  { key: 'access', label: 'Acessos', description: 'Pessoas, papéis e convites da oficina' },
  { key: 'fiscal', label: 'Fiscal', description: 'Certificado digital, titular e automações da SEFAZ' },
  { key: 'invoices', label: 'Notas de compra', description: 'Notas recebidas dos fornecedores' },
  { key: 'pricing', label: 'Precificação', description: 'Preço de venda, regras e perfil tributário' },
  { key: 'payables', label: 'Contas a pagar', description: 'Parcelas, lançamentos e pagamentos' },
  { key: 'learning', label: 'Aprendizado', description: 'Tempos de serviço aprendidos com as OS' },
  { key: 'catalog', label: 'Catálogo de peças', description: 'Vínculo das peças da oficina com o catálogo da plataforma' },
  { key: 'connections', label: 'Conexões', description: 'Contas conectadas da oficina: marketplaces, pagamentos e outros serviços' },
  { key: 'marketplace', label: 'Marketplaces', description: 'Canal da oficina em cada marketplace' },
  { key: 'workforce', label: 'Equipe', description: 'Cadastro de pessoas, vínculos e funções da oficina' },
];

/** Permissões que a tela destaca como sensíveis. */
const HIGH_RISK = new Set(['access.manage', 'fiscal.manage', 'payables.pay', 'marketplace.manage', 'connections.manage', 'workforce.manage']);

interface RawPermission {
  key: string;
  effect: 'read' | 'write';
  description: string;
  status?: string;
}

function load(): PermissionDef[] {
  const raw = JSON.parse(readFileSync(MANIFEST_URL, 'utf8')) as { namespaces: Record<string, { permissions: RawPermission[] }> };
  const ns = raw.namespaces[FIXER_NAMESPACE];
  if (!ns) throw new Error(`control-plane.manifest.json sem o namespace "${FIXER_NAMESPACE}"`);
  const groups = new Set(PERMISSION_GROUPS.map((g) => g.key));
  return ns.permissions
    .filter((p) => (p.status ?? 'active') === 'active')
    .map((p) => {
      const group = p.key.split('.')[0] as PermissionGroup;
      if (!groups.has(group)) throw new Error(`permissão ${p.key} sem grupo de tela (acrescente o grupo em PERMISSION_GROUPS)`);
      return { key: p.key, label: p.description, effect: p.effect, group, ...(HIGH_RISK.has(p.key) ? { risk: 'high' as const } : {}) };
    });
}

export const PERMISSIONS: readonly PermissionDef[] = load();

/** Permissão que administra os próprios acessos. */
export const ACCESS_MANAGE = 'access.manage';
