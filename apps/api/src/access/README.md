# access — tela Acessos (cliente do control plane)

Pessoas, papéis e convites da oficina (tela **Configurações → Acessos**, `apps/web/src/features/access`). Desde a F5.8 da spec
`control-plane-contas-e-acesso` (repositório `platform`), o Fixer **não guarda nem decide acesso**: tudo é do control plane, e esta tela é cliente dele.

```
access.controller ──▶ access.service ──┬─▶ ControlPlaneAccessClient   API de contas e acesso, chave `product` presa ao Fixer
                                       └─▶ PlanLimits                 cota `fixer.users` (capacidade do Fixer)
```

- **Permissões**: declaradas no manifesto `apps/api/control-plane.manifest.json` (namespace `fixer`, com `effect` read/write). O control plane as registra
  e calcula o acesso de cada pessoa; o Fixer lê o resultado (`principal.scopes`, via `@max-gateway/auth` com `accepts`). Rota nova com
  `@RequirePermission` → declare a permissão no manifesto e rode `npm run check:manifest`. Grupo e destaque de risco de tela ficam em `auth/permissions.catalog.ts`.
- **Papéis**: os de sistema vêm do manifesto (`fixer_admin`) e o padrão por papel da conta (`roleDefaults`: dono e admin recebem `fixer_admin`). A conta
  cria papéis próprios no namespace `fixer` (`POST /v1/orgs/{org}/roles`). Atribuir papéis a alguém marca o acesso como explícito; "voltar ao padrão"
  apaga a marca (`DELETE /v1/orgs/{org}/members/{user}/access/fixer`).
- **Regras** (dono não sai, papel de sistema não muda, permissão descontinuada, escopo): do control plane. O erro dele passa à tela com o mesmo status e código.
- **Convite**: `POST /v1/orgs/{org}/members` (papel `member` na conta) e depois as atribuições. A identidade (login, e-mail de definir senha) é criada
  pelo control plane. Reativar = convidar de novo.
- **Cota** (`fixer.users`): convite, reativação e primeiro papel conferem os assentos (pessoas ativas com alguma permissão do Fixer).
- **Trilha**: a do control plane (`audit_log`), com a chave do Fixer como autora; operador consulta no max-admin.

Rotas (`/access`): `GET me`, `GET catalog`, `GET|POST roles`, `PATCH|DELETE roles/:id`, `GET|POST members`, `PUT|DELETE members/:userId/roles`,
`POST members/:userId/{deactivate,reactivate}`. `:userId` e `:id` são ids do control plane (UUID).
