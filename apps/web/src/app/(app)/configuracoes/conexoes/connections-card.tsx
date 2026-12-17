'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, KeyRound, Plug, RefreshCw, TriangleAlert, Unplug, Users } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { deleteJson, getJson, postJson, putJson } from '@/lib/client-api';
import {
  type Account,
  type AccountUses,
  type App,
  appChoices,
  type Condition,
  conditionsOf,
  type Connector,
  CONNECTIONS_URL,
  type ConnectionsOverview,
  type Field,
  groupByCategory,
  openProofRequests,
  returnOutcome,
  type Started,
} from '@/lib/connections';
import { cn } from '@/lib/utils';
import { complete, ConnectDialog, type ConnectInput, FieldInputs } from './connect-dialog';
import { ProofRequests } from './proof-requests';

export const CONNECTIONS_KEY = ['connections'] as const;
const TONE = {
  ok: 'bg-emerald-50 text-emerald-900 ring-emerald-200',
  warn: 'bg-amber-50 text-amber-900 ring-amber-200',
  bad: 'bg-red-50 text-red-900 ring-red-200',
  muted: 'bg-muted text-muted-foreground ring-border',
} as const;

/**
 * Página Conexões da oficina: o catálogo de conectores que a plataforma oferece, uma seção por categoria (tudo vem da API). Conectar leva a pessoa ao
 * provedor (OAuth) ou pede a credencial; ela volta para esta tela com o resultado na URL. Cada conta mostra o estado, as pendências e os usos.
 */
export function ConnectionsCard() {
  const qc = useQueryClient();
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [connecting, setConnecting] = useState<Connector | null>(null);
  const [credential, setCredential] = useState<{ account: Pick<Account, 'id' | 'label' | 'version'>; fields: Field[] } | null>(null);
  const [usesOf, setUsesOf] = useState<Account | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const overview = useQuery({ queryKey: CONNECTIONS_KEY, queryFn: () => getJson<ConnectionsOverview>(CONNECTIONS_URL, 'Não foi possível carregar as conexões.') });
  const refresh = () => qc.invalidateQueries({ queryKey: CONNECTIONS_KEY });

  const connect = useMutation({
    mutationFn: async ({ c, input }: { c: Connector; input: ConnectInput }) => {
      let appId: string | undefined;
      if (input.app?.kind === 'own') appId = input.app.appId;
      if (input.app?.kind === 'new') appId = (await putJson<App>(`${CONNECTIONS_URL}/apps/${c.slug}`, { fields: input.app.fields }, 'Não foi possível cadastrar o aplicativo.')).id;
      return postJson<Started>(`${CONNECTIONS_URL}/accounts`, { connector: c.slug, label: input.label, uses: input.uses, ...(appId ? { appId } : {}) }, 'Não foi possível conectar.');
    },
    onSuccess: (r, { c, input }) => {
      if (r.authorizeUrl) return window.location.assign(r.authorizeUrl);
      setConnecting(null);
      void refresh();
      setCredential({ account: { id: r.accountId, label: input.label, version: 1 }, fields: c.method === 'supplied' ? c.credentialFields : [] });
    },
    onError: (e) => setDialogError(e.message),
  });
  const reauthorize = useMutation({
    mutationFn: (a: Account) => postJson<Started>(`${CONNECTIONS_URL}/accounts/${a.id}/reauthorize`, { version: a.version }, 'Não foi possível iniciar a autorização.'),
    onSuccess: (r) => r.authorizeUrl && window.location.assign(r.authorizeUrl),
    onError: (e) => setError(e.message),
  });
  const revoke = useMutation({
    mutationFn: (a: Account) => deleteJson(`${CONNECTIONS_URL}/accounts/${a.id}?version=${a.version}`, 'Não foi possível desconectar a conta.'),
    onSuccess: () => {
      setRevoking(null);
      return refresh();
    },
    onError: (e) => {
      setRevoking(null);
      setError(e.message);
    },
  });

  // Volta do provedor: mostra o resultado (o texto vem do serviço) e limpa a URL para um F5 não repetir nada.
  const handled = useRef(false);
  const outcomes = overview.data?.authorizationOutcomes;
  useEffect(() => {
    if (!outcomes || handled.current) return;
    const outcome = returnOutcome(params, outcomes);
    if (!outcome) return;
    handled.current = true;
    router.replace(path);
    if (outcome.kind === 'error') setError(outcome.message);
    else setNotice(outcome.message);
  }, [params, outcomes]);

  const data = overview.data;
  const busy = reauthorize.isPending || revoke.isPending;

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-900">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {error}
        </p>
      )}
      {notice && !error && (
        <p role="status" className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-900">
          <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" /> {notice}
        </p>
      )}
      {overview.isPending && <p className="text-sm text-muted-foreground">Carregando…</p>}
      {overview.isError && (
        <p role="alert" className="text-sm font-medium text-red-900">
          {overview.error.message}
        </p>
      )}
      {data && !data.enabled && <p className="rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">Conexões ainda não está disponível neste ambiente.</p>}
      {data?.enabled && <ProofRequests requests={openProofRequests(data.proofRequests, data.items, data.apps)} queryKey={CONNECTIONS_KEY} />}
      {data?.enabled && data.items.length === 0 && <p className="rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">Nenhum conector disponível ainda.</p>}

      {data?.enabled &&
        groupByCategory(data.items, data.categories).map(({ category, connectors }) => (
          <div key={category.key} role="group" aria-labelledby={`category-${category.key}`} className="space-y-3">
            <div>
              <h2 id={`category-${category.key}`} className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                {category.label}
              </h2>
              {category.description && <p className="text-sm text-muted-foreground">{category.description}</p>}
            </div>
            {connectors.map((c) => (
              <ConnectorSection
                key={c.slug}
                connector={c}
                accounts={data.accounts.filter((a) => a.connector === c.slug)}
                apps={data.apps}
                conditions={data.conditions}
                busy={busy}
                revoking={revoking}
                setRevoking={setRevoking}
                onConnect={() => {
                  setError(null);
                  setNotice(null);
                  setDialogError(null);
                  setConnecting(c);
                }}
                onReauthorize={(a) => {
                  setError(null);
                  reauthorize.mutate(a);
                }}
                onCredential={(a) => setCredential({ account: a, fields: c.method === 'supplied' ? c.credentialFields : [] })}
                onUses={setUsesOf}
                onRevoke={(a) => revoke.mutate(a)}
              />
            ))}
          </div>
        ))}

      {connecting && data && (
        <ConnectDialog
          connector={connecting}
          apps={data.apps}
          busy={connect.isPending}
          error={dialogError}
          onOpenChange={(o) => !o && setConnecting(null)}
          onSubmit={(input) => {
            setDialogError(null);
            connect.mutate({ c: connecting, input });
          }}
        />
      )}
      {credential && <CredentialDialog {...credential} onDone={() => void refresh()} onClose={() => setCredential(null)} />}
      {usesOf && <UsesDialog account={usesOf} onChanged={() => void refresh()} onClose={() => setUsesOf(null)} />}
    </div>
  );
}

function ConnectorSection({
  connector: c,
  accounts,
  apps,
  conditions,
  busy,
  revoking,
  setRevoking,
  onConnect,
  onReauthorize,
  onCredential,
  onUses,
  onRevoke,
}: {
  connector: Connector;
  accounts: Account[];
  apps: App[];
  conditions: Condition[];
  busy: boolean;
  revoking: string | null;
  setRevoking: (id: string | null) => void;
  onConnect: () => void;
  onReauthorize: (a: Account) => void;
  onCredential: (a: Account) => void;
  onUses: (a: Account) => void;
  onRevoke: (a: Account) => void;
}) {
  const titleId = `connector-${c.slug}`;
  const canConnect = c.state === 'published' && (c.method !== 'oauth2_code' || appChoices(c, apps).length > 0);
  return (
    <section aria-labelledby={titleId} className="space-y-4 rounded-2xl border bg-card p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-brand/10 text-brand">
          {c.presentation.icon ? <img src={c.presentation.icon} alt="" className="size-9 object-cover" /> : <Plug className="size-5" />}
        </span>
        <div className="min-w-0">
          <h3 id={titleId} className="text-base font-semibold">
            {c.presentation.name}
          </h3>
          {c.presentation.description && <p className="text-sm text-muted-foreground">{c.presentation.description}</p>}
        </div>
      </div>

      {accounts.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {accounts.map((a) => {
            const pending = conditionsOf(conditions, a.id);
            return (
              <li key={a.id} className="space-y-2 p-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{a.label}</p>
                    {a.displayName && <p className="truncate text-xs text-muted-foreground">{a.displayName}</p>}
                  </div>
                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', TONE[a.status.tone])}>{a.status.label}</span>
                </div>
                {a.status.hint && <p className="text-xs text-muted-foreground">{a.status.hint}</p>}
                {pending.map((p) => (
                  <p key={p.key} className="flex items-center gap-1.5 text-xs font-medium text-amber-900">
                    <TriangleAlert aria-hidden className="size-3.5" /> {p.title}
                  </p>
                ))}
                {revoking === a.id ? (
                  <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                    <p className="font-medium">Desconectar “{a.label}”? Os serviços que usam esta conta perdem o acesso; para voltar, será preciso conectar de novo.</p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => onRevoke(a)}>
                        Desconectar
                      </Button>
                      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setRevoking(null)}>
                        Cancelar
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => onUses(a)}>
                      <Users aria-hidden /> Usos
                    </Button>
                    {c.method === 'oauth2_code' && a.state !== 'active' && (
                      <Button type="button" size="sm" disabled={busy} onClick={() => onReauthorize(a)}>
                        <RefreshCw aria-hidden /> Reconectar
                      </Button>
                    )}
                    {c.method === 'supplied' && (
                      <Button type="button" size="sm" variant={a.state === 'active' ? 'outline' : 'default'} onClick={() => onCredential(a)}>
                        <KeyRound aria-hidden /> {a.state === 'active' ? 'Trocar credencial' : 'Enviar credencial'}
                      </Button>
                    )}
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setRevoking(a.id)}>
                      <Unplug aria-hidden /> Desconectar
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canConnect ? (
        <div>
          <Button type="button" disabled={busy} onClick={onConnect}>
            <Plug aria-hidden /> {accounts.length === 0 ? `Conectar ${c.presentation.name}` : 'Conectar outra conta'}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{c.state === 'paused' ? 'Este conector não aceita contas novas no momento.' : 'A conexão ainda não está disponível. Fale com o suporte.'}</p>
      )}
    </section>
  );
}

function CredentialDialog({ account, fields, onDone, onClose }: { account: Pick<Account, 'id' | 'label' | 'version'>; fields: Field[]; onDone: () => void; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const send = useMutation({
    mutationFn: () =>
      postJson(`${CONNECTIONS_URL}/accounts/${account.id}/credential`, { version: account.version, fields: Object.fromEntries(fields.map((f) => [f.key, (values[f.key] ?? '').trim()])) }, 'A credencial foi recusada.'),
    onSuccess: () => {
      onDone();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !send.isPending && !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle className="text-lg font-semibold">Credencial de “{account.label}”</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">Conferida no provedor antes de ser gravada, cifrada. Ela não volta para a tela.</DialogDescription>
        <div className="mt-4 space-y-3">
          <FieldInputs idPrefix="cx-cred" fields={fields} values={values} onChange={setValues} />
          {send.isError && (
            <p role="alert" className="text-sm font-medium text-red-900">
              {send.error.message}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={send.isPending} onClick={onClose}>
              Cancelar
            </Button>
            <Button type="button" disabled={!complete(fields, values) || send.isPending} onClick={() => send.mutate()}>
              Enviar
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const USE_STATUS = { on: 'Ligado', off: 'Desligado', available: 'Disponível', upgrade_available: 'Pede mais acesso' } as const;

/** Os usos da conta: ligar dá o consentimento da pessoa (com o texto mostrado aqui); desligar tira o acesso daquele serviço à conta. */
function UsesDialog({ account, onChanged, onClose }: { account: Account; onChanged: () => void; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ['connections', 'uses', account.id];
  const q = useQuery({ queryKey: key, queryFn: () => getJson<AccountUses>(`${CONNECTIONS_URL}/accounts/${account.id}/uses`, 'Não foi possível carregar os usos.') });
  const done = (r: AccountUses) => {
    qc.setQueryData(key, r);
    onChanged();
  };
  const enable = useMutation({ mutationFn: (use: string) => postJson<AccountUses>(`${CONNECTIONS_URL}/accounts/${account.id}/uses`, { use }, 'Não foi possível ligar o uso.'), onSuccess: done });
  const decline = useMutation({ mutationFn: (use: string) => deleteJson<AccountUses>(`${CONNECTIONS_URL}/accounts/${account.id}/uses/${encodeURIComponent(use)}`, 'Não foi possível desligar o uso.'), onSuccess: done });
  const busy = enable.isPending || decline.isPending;
  const failure = enable.error ?? decline.error ?? q.error;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle className="text-lg font-semibold">Usos de “{account.label}”</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">Quais serviços da plataforma usam esta conta e para quê.</DialogDescription>
        <div className="mt-4 space-y-3">
          {q.isPending && <p className="text-sm text-muted-foreground">Carregando…</p>}
          {failure && (
            <p role="alert" className="text-sm font-medium text-red-900">
              {failure.message}
            </p>
          )}
          {(q.data?.items ?? []).map((u) => (
            <div key={u.consumer} className="flex items-start gap-3 text-sm">
              <div className="min-w-0 flex-1">
                <p>
                  <span className="font-medium">{u.consumerLabel}</span> <span className="text-xs text-muted-foreground">· {USE_STATUS[u.status]}</span>
                </p>
                <p className="text-muted-foreground">{u.description}</p>
                <p className="text-xs text-muted-foreground">{u.purposes.map((p) => `${p.label}${p.effect === 'read' ? ' (só leitura)' : ''}`).join(' · ')}</p>
              </div>
              {u.status !== 'on' && (
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => enable.mutate(u.consumer)}>
                  {u.status === 'upgrade_available' ? 'Aceitar' : 'Ligar'}
                </Button>
              )}
              {(u.status === 'on' || u.status === 'upgrade_available') && (
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => decline.mutate(u.consumer)}>
                  Desligar
                </Button>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
