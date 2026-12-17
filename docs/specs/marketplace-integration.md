# Conexões e canal de marketplace

Duas telas, cada uma com o seu dono (spec `connections` §8.2 no repositório platform):

- **Configurações → Conexões** (`apps/web/src/app/(app)/configuracoes/conexoes`, API `apps/api/src/connections`): o catálogo de conectores do serviço
  `connections` da plataforma. Serve a qualquer conector (marketplace, pagamento, dados), sem lista no código: categorias, conectores, usos, passo a passo do app
  e texto da volta do OAuth vêm de `GET /v1/connectors`. A oficina conecta, reautoriza, envia credencial, desconecta e liga ou desliga os usos de cada conta.
- **Configurações → Marketplaces** (`.../marketplaces`, API `apps/api/src/marketplace`): o que é do domínio, o canal oficina → conta em cada marketplace que o
  serviço `marketplace` opera (`GET /v1/providers`, `GET /v1/channels`): vincular a conta à oficina, pausar e retomar.

## Como fala com os serviços
- **`connections`**: pelo cliente de gestão de `@max-gateway/connections-client`, com o **token da pessoa** logada (o Next repassa o `Authorization` à API; o
  consentimento é dado por pessoa, §5.4 da spec). Sem client próprio. A organização vem do Principal (`X-Org-Id`), nunca do corpo.
- **`marketplace`**: client `fixer-marketplace` (client credentials, token em cache), organização por `X-Org-Id`.
- A API do Fixer nunca recebe nem devolve token ou segredo de conta externa.
- O Fixer não tem lojas: o canal usa o id da organização como `storeId`. O marketplace da conta vem do `connections`, nunca do pedido.
- Conectar é livre em qualquer plano (spec connections): não há direito por conector nem `PlanLimits` aqui.
- Permissões: Conexões não tem permissão do Fixer: quem pode ler ou conectar é decisão do `connections` (`connections:read` / `connections:write`, papel
  `connections_admin` que o control plane dá a dono e admin da conta). O canal tem `marketplace.read` e `marketplace.manage`, do papel Admin, no
  `control-plane.manifest.json`. (`connections.read`/`connections.manage` do Fixer ficam `deprecated` e saem do manifesto na próxima versão.)

## Conectar
1. A pessoa escolhe o nome da conta e marca os usos (cada uso marcado vira consentimento com o texto mostrado; os não marcados ficam registrados como recusados).
2. No OAuth, o app: o compartilhado da plataforma, um da oficina já cadastrado ou um novo (passo a passo e endereço de retorno do conector; o segredo vai para o
   cofre do serviço e não volta).
3. A API cadastra a `CONNECTIONS_RETURN_URL` em `oauth.allowedReturnUrls` da oficina (preserva o resto, `If-Match`) e devolve a `authorizeUrl`; na credencial
   preenchida, a tela pede os campos e o serviço os confere no provedor antes de gravar.
4. Na volta, Conexões mostra o texto do serviço e limpa a URL. Vincular a conta à oficina é na tela de Marketplaces.

## Configuração (apps/api/.env.example)
`MARKETPLACE_URL`, `MARKETPLACE_TOKEN_URL` e `MARKETPLACE_CLIENT_SECRET` ligam a tela de Marketplaces; `CONNECTIONS_URL` e `CONNECTIONS_RETURN_URL` ligam a de
Conexões. Sem elas, cada tela diz "não disponível".

## Operação (uma vez por ambiente)
- Segredo do client `fixer-marketplace` no ambiente da API do Fixer (`KC_SECRET_FIXER_MARKETPLACE` do Keycloak da plataforma).
- O token de login da pessoa precisa da audiência `connections` (cadastro `web-clients` do control plane; feito em produção em 16/12/2026).
- O manifesto do Fixer aplicado no control plane (`apply-manifest`) a cada mudança dele.

**Catálogo do `connections` (16/12/2026, M5 da spec connections):** sai `@max-gateway/marketplace-accounts` (e o client `fixer-connections`, o direito
`connections.connector.*` e a `MARKETPLACE_RETURN_URL`); entram a página Conexões e `CONNECTIONS_RETURN_URL` (as permissões são do `connections`, não do Fixer). Corte
coordenado com o `connections` novo (o `/v1` antigo deixa de mandar `entitled`). Reversão: voltar à imagem anterior do Fixer e ao `.env` anterior, junto
com a imagem anterior do `connections`.
