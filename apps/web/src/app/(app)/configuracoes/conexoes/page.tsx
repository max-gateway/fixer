import { Suspense } from 'react';
import { ConnectionsCard } from './connections-card';

export const metadata = { title: 'Conexões' };

// Quem pode ler ou conectar é decisão do serviço `connections` (token da pessoa); a recusa chega com a mensagem pronta do serviço e o cartão a mostra.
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
