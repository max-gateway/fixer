# Integração com o serviço `marketplace` da plataforma

Configurações → Marketplaces conecta a conta de vendedor do Mercado Livre da oficina. O Fixer é só cliente: contas, OAuth, cofre e conexões vivem no serviço `marketplace` (repositório platform-marketplace, `docs/specs/marketplace-connections.md`).

## Como fala com o serviço
- `apps/api/src/marketplace`: único ponto de saída. Usa o pacote compartilhado `@max-gateway/marketplace-accounts` (regra de apps, conta, retorno do OAuth e canal é do pacote, igual para todos os produtos); o Fixer só liga os dois clients (`fixer-connections`, `fixer-marketplace`) e traduz erro em resposta. Autentica como o client `fixer-marketplace` (client credentials, token em cache) e escolhe a organização por `X-Org-Id`; a concessão dessa organização vem do control plane (projeção do serviço), que fecha por padrão.
- **Qualquer marketplace**: a lista vem de `GET /v1/providers` do serviço (com o direito da oficina e como ligar cada um); o Fixer não tem lista própria. Acrescentar um provider no serviço o faz aparecer na tela. Só o texto de ajuda para criar o app é por marketplace (`GUIDES` em `apps/web/src/lib/marketplace.ts`), com texto genérico para os que não têm.
- A API do Fixer nunca recebe nem devolve token ou segredo: só estado da conta, perfil e conexão.
- O Fixer não tem lojas: a conexão usa o id da organização como `storeId`.
- Direito do plano: `connections.connector.<marketplace>` (control plane; o direito é do `connections`, D58), conferido pelo serviço e também pelo Fixer (`PlanLimits.assertFeature`: chave ausente = liberada, `false` = 402).
- Permissões: `marketplace.read` (ver) e `marketplace.manage` (conectar, vincular, pausar, desconectar), dadas ao papel Admin pelo catálogo de permissões.

## Dois jeitos de autorizar (ambos prontos no backend)
| Modo | App no marketplace | A oficina faz |
|---|---|---|
| **Compartilhado** (`source: platform`) | um app da Max Gateway por marketplace, cadastrado só pelo operador | só dá um nome à conta e autoriza |
| **Próprio** (`source: tenant`) | o app da própria oficina (exige a flag `connections.byo_app`) | cria o app (assistente na tela), cola ID e chave, autoriza |

O app compartilhado exige cadastro de desenvolvedor e validação de documentos de cada marketplace; enquanto não existir, `ready` é falso e a tela oferece o assistente do app próprio. Quando o operador cadastrar o app compartilhado (runbook `marketplace-app-compartilhado.md` no repositório da plataforma), a mesma tela passa a pedir só o nome, sem mudança de código. Se a oficina já tem app próprio, ele tem preferência.

## Autoatendimento da oficina
O backend monta o ambiente a partir do que a oficina informa (`MarketplaceService.connect`), em ordem:
1. se vieram credenciais, cadastra o app da oficina no cofre do serviço (ou troca o segredo do ativo); o segredo nunca volta;
2. escolhe o app: o da oficina, senão o compartilhado;
3. registra a `MARKETPLACE_RETURN_URL` em `oauth.allowedReturnUrls` da oficina (preserva o resto, usa `If-Match`, idempotente);
4. inicia a autorização e devolve a `authorizeUrl`.
Na volta, a tela vincula a conta (`POST /marketplace/accounts/:id/link`; o marketplace da conta vem do serviço) e limpa a URL.

Fora do alcance da oficina (decisão comercial no control plane): o direito `connections.connector.<marketplace>` e a flag `connections.byo_app` da assinatura. Sem eles o serviço recusa com mensagem clara, mostrada na janela.

## Configuração (apps/api/.env.example)
`MARKETPLACE_URL`, `MARKETPLACE_TOKEN_URL`, `MARKETPLACE_CLIENT_SECRET` e `MARKETPLACE_RETURN_URL` ligam a integração (sem elas a tela diz "não disponível"). A lista de marketplaces, o endereço de retorno do OAuth, o passo a passo de criação do app, o estado de cada conta e o texto da volta do OAuth vêm do serviço (`GET /v1/providers` e `GET /v1/accounts`): o Fixer não guarda nada por marketplace, então um marketplace novo no serviço aparece aqui sem deploy do Fixer.

A partir da F3 do `connections` (docs/specs/connections.md na plataforma), contas, apps OAuth e o retorno do OAuth são do serviço `connections` (`CONNECTIONS_URL`, `CONNECTIONS_CLIENT_SECRET`, client `fixer-connections`); o `marketplace` guarda só o canal oficina → conta, a lista de marketplaces e a publicação. A integração só liga com os dois serviços configurados. A conta nasce concedida a quem o operador marcou para o tipo do conector (concessão padrão do `connections`, D56: o Fixer não envia `consumer` nem `purposes`); revogar é no `connections`, e o canal é revogado pelo `marketplace` ao receber `account.revoked`.

## Operação (uma vez por ambiente)
- Segredo do client `fixer-marketplace` no ambiente da API do Fixer (`KC_SECRET_FIXER_MARKETPLACE` do Keycloak da plataforma).
- Direito do provider e `byo_app` concedidos às assinaturas do Fixer (`grant-marketplace.sh`).
- O Fixer depende de `GET /v1/providers` e do campo `source` de `GET /v1/apps`: o serviço precisa estar na versão com o app compartilhado (migração 020) **antes** de o Fixer novo subir.

**Migração para o pacote (D60, 02/12/2026):** `marketplace.client.ts` (cliente HTTP próprio, duplicado do Rocket) saiu; `marketplace.service.ts` virou uma casca fina sobre `MarketplaceAccounts`. Rotas, permissões, variáveis de ambiente e o formato da resposta não mudaram (a visão ganhou campos: `apps`, `version`, `externalSellerId`, `options`). Reversão: voltar ao commit anterior (nenhuma mudança de dados ou ambiente).
