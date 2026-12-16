// O que é deste repositório na verificação de acesso (scripts/check-acesso.mjs). Cada exceção diz por que existe e quando sai.
export const roots = ['apps', 'packages', 'scripts'];
/** Únicos lugares que podem abrir um token. */
export const authModules = ['apps/api/src/auth/'];
export const exceptions = [
  {
    rule: 'leitor-de-token',
    path: 'apps/notifications/src/api/auth.guard.ts',
    reason: 'Cópia legada do `notifications` (a fonte está na plataforma). Só lê identidade (e-mail e nome). Sai com a pasta.',
  },
  {
    rule: 'escrita-no-keycloak',
    path: 'scripts/sync-keycloak-host.mjs',
    reason: 'Só desenvolvimento: ajusta o endereço de retorno no realm local `fixer-dev`. Não alcança o realm da plataforma.',
  },
];
