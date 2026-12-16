import { Suspense } from 'react';
import { ConnectionsCard } from './connections-card';

export const metadata = { title: 'Conexões' };

// As permissões (`connections.read` e `connections.manage`) são conferidas pela API: sem elas a lista responde com a mensagem pronta e o cartão a mostra.
export default function ConnectionsPage() {
  return (
    <section className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">Conexões</h1>
      <p className="text-sm text-muted-foreground">Contas que a plataforma usa em nome da oficina: marketplaces, pagamentos e o que mais estiver no catálogo.</p>
      <Suspense>
        <ConnectionsCard />
      </Suspense>
    </section>
  );
}
