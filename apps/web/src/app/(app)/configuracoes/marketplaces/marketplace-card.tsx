'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, Plug, Store, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { getJson, postJson } from '@/lib/client-api';
import { CONNECTIONS_URL, type ConnectionsOverview } from '@/lib/connections';
import { MARKETPLACE_URL, type MarketplaceOverview } from '@/lib/marketplace';
import { cn } from '@/lib/utils';

const KEY = ['marketplace'] as const;
const TONE = {
  ok: 'bg-emerald-50 text-emerald-900 ring-emerald-200',
  warn: 'bg-amber-50 text-amber-900 ring-amber-200',
  bad: 'bg-red-50 text-red-900 ring-red-200',
  muted: 'bg-muted text-muted-foreground ring-border',
} as const;

/**
 * Canal da oficina em cada marketplace que o serviço opera (a lista vem da API): qual conta a oficina usa, e pausar ou retomar. As contas são conectadas na
 * página Conexões; aqui aparecem as que são deste marketplace.
 */
export function MarketplaceCard() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const overview = useQuery({ queryKey: KEY, queryFn: () => getJson<MarketplaceOverview>(MARKETPLACE_URL, 'Não foi possível carregar os marketplaces.') });
  const connections = useQuery({ queryKey: ['connections'], queryFn: () => getJson<ConnectionsOverview>(CONNECTIONS_URL, 'Não foi possível carregar as contas.') });
  const act = useMutation({
    mutationFn: (url: string) => postJson(url, {}, 'Não foi possível concluir a ação.'),
    onSuccess: () => {
      setError(null);
      return qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => setError(e.message),
  });

  const data = overview.data;
  const accounts = connections.data?.accounts ?? [];

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-900">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {error}
        </p>
      )}
      {overview.isPending && <p className="text-sm text-muted-foreground">Carregando…</p>}
      {overview.isError && (
        <p role="alert" className="text-sm font-medium text-red-900">
          {overview.error.message}
        </p>
      )}
      {connections.isError && (
        <p role="alert" className="text-sm font-medium text-red-900">
          {connections.error.message}
        </p>
      )}
      {data && !data.enabled && <p className="rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">Marketplaces ainda não está disponível neste ambiente.</p>}
      {data?.enabled && data.providers.length === 0 && <p className="rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">Nenhum marketplace está disponível para a sua oficina.</p>}

      {data?.enabled &&
        [...data.providers]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => {
            const titleId = `marketplace-${p.slug}`;
            const channel = data.channels.find((c) => c.provider === p.slug);
            const mine = accounts.filter((a) => a.connector === p.slug);
            return (
              <section key={p.slug} aria-labelledby={titleId} className="space-y-4 rounded-2xl border bg-card p-5 shadow-xs">
                <div className="flex items-start gap-3">
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand">
                    <Store className="size-5" />
                  </span>
                  <div className="min-w-0">
                    <h3 id={titleId} className="text-base font-semibold">
                      {p.name}
                    </h3>
                    <p className="text-sm text-muted-foreground">A conta que a oficina usa no {p.name}.</p>
                  </div>
                </div>

                {mine.length === 0 ? (
                  <p className="rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">
                    Nenhuma conta do {p.name} conectada.{' '}
                    <Link href="/configuracoes/conexoes" className="font-medium text-brand underline-offset-4 hover:underline">
                      Conectar em Conexões
                    </Link>
                  </p>
                ) : (
                  <ul className="divide-y rounded-lg border">
                    {mine.map((a) => {
                      const linked = channel?.accountId === a.id ? channel : undefined;
                      return (
                        <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{a.label}</p>
                            {a.displayName && <p className="truncate text-xs text-muted-foreground">{a.displayName}</p>}
                          </div>
                          <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', TONE[a.status.tone])}>{a.status.label}</span>
                          {linked && <span className="text-xs font-medium text-emerald-900">{linked.state === 'paused' ? 'Pausada na oficina' : 'Em uso pela oficina'}</span>}
                          {!channel && a.state === 'active' && (
                            <Button type="button" size="sm" disabled={act.isPending} onClick={() => act.mutate(`${MARKETPLACE_URL}/accounts/${a.id}/link`)}>
                              <Plug aria-hidden /> Vincular à oficina
                            </Button>
                          )}
                          {linked?.state === 'active' && (
                            <Button type="button" size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate(`${MARKETPLACE_URL}/channels/${linked.id}/pause`)}>
                              <Pause aria-hidden /> Pausar
                            </Button>
                          )}
                          {linked?.state === 'paused' && (
                            <Button type="button" size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate(`${MARKETPLACE_URL}/channels/${linked.id}/resume`)}>
                              <Play aria-hidden /> Retomar
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
    </div>
  );
}
