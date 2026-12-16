// Escolha da organização (oficina) ativa. Lógica PURA (sem Next): o servidor pergunta as oficinas à API, lê o cookie e chama estas funções.
// A API é quem decide de verdade: o cabeçalho X-Org-Id só escolhe entre as oficinas em que o control plane deixa a pessoa entrar.

/** Cookie com a organização escolhida (só o id; httpOnly, definido pela rota de seleção). */
export const ORG_COOKIE = 'fixer_org';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);

export interface ActiveOrg {
  /** Organização a enviar no X-Org-Id; `null` quando não há o que enviar (sem oficina, ou API fora) ou ainda é preciso escolher. */
  active: string | null;
  /** O usuário participa de mais de uma oficina e ainda não escolheu (ou a escolha guardada não vale mais). */
  needsChoice: boolean;
}

export function pickActiveOrg(orgs: string[], saved?: string | null): ActiveOrg {
  if (orgs.length === 0) return { active: null, needsChoice: false }; // nada a enviar (sem acesso: quem decide a tela é o `noAccess` do servidor)
  if (orgs.length === 1) return { active: orgs[0]!, needsChoice: false };
  const wanted = saved?.toLowerCase();
  if (wanted && orgs.includes(wanted)) return { active: wanted, needsChoice: false };
  return { active: null, needsChoice: true };
}
