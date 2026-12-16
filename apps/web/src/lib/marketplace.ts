// Canal da oficina em cada marketplace (serviço `marketplace` da plataforma), como a API do Fixer o devolve. As contas são da página Conexões
// (lib/connections.ts). NADA aqui é de um marketplace só: a lista vem do serviço.

export type MarketplaceProvider = { slug: string; name: string; capabilities: string[] };
export type Channel = { id: string; storeId: string; provider: string; accountId: string; state: string };
export type MarketplaceOverview = { enabled: boolean; providers: MarketplaceProvider[]; channels: Channel[] };

export const MARKETPLACE_URL = '/api/marketplace';
