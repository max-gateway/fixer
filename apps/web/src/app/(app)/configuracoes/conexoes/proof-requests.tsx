'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Loader2, LockKeyhole, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { postJson } from '@/lib/client-api';
import { CONNECTIONS_URL, type OpenProofRequest } from '@/lib/connections';
import { complete, CopyField, FieldInputs } from './connect-dialog';

const DAYS = [1, 3, 7, 14, 30];
const dateOf = (iso: string) => new Date(iso).toLocaleDateString('pt-BR');

/**
 * Pedidos da plataforma para provar um conector com o app da oficina (spec connections §4.3.1). Ceder é consentir: a pessoa escolhe o app e o prazo, e pode
 * revogar a qualquer momento. A plataforma usa o app só dentro do serviço, numa conta de teste dela, revogada ao fim; nada é copiado nem emprestado.
 */
export function ProofRequests({ requests, queryKey }: { requests: OpenProofRequest[]; queryKey: readonly unknown[] }) {
  const qc = useQueryClient();
  const [accepting, setAccepting] = useState<OpenProofRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey });
  const end = useMutation({
    mutationFn: ({ r, action }: { r: OpenProofRequest; action: 'decline' | 'revoke' }) =>
      postJson(`${CONNECTIONS_URL}/proof-requests/${r.id}/${action}`, {}, action === 'decline' ? 'Não foi possível recusar o pedido.' : 'Não foi possível revogar a cessão.'),
    onSuccess: () => {
      setError(null);
      return refresh();
    },
    onError: (e) => setError(e.message),
  });
  if (requests.length === 0) return null;
  return (
    <div role="group" aria-labelledby="proof-requests" className="space-y-3">
      <h2 id="proof-requests" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Pedidos de prova da plataforma
      </h2>
      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-900">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {error}
        </p>
      )}
      {requests.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-4">
          <FlaskConical aria-hidden className="size-5 text-brand" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{r.connectorName}</p>
            <p className="text-sm text-muted-foreground">
              {r.state === 'requested'
                ? `A plataforma pede o aplicativo da oficina para provar este conector antes de oferecê-lo (até ${dateOf(r.expiresAt)}).`
                : `Aplicativo ${r.grantedApp ? `“${r.grantedApp.label}” ` : ''}cedido para as provas até ${dateOf(r.expiresAt)}.`}
            </p>
            {r.note && <p className="text-xs text-muted-foreground">Recado: {r.note}</p>}
          </div>
          {r.state === 'requested' ? (
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" disabled={end.isPending} onClick={() => end.mutate({ r, action: 'decline' })}>
                Recusar
              </Button>
              <Button type="button" size="sm" disabled={end.isPending} onClick={() => setAccepting(r)}>
                Ceder o aplicativo
              </Button>
            </div>
          ) : (
            <Button type="button" size="sm" variant="outline" disabled={end.isPending} onClick={() => end.mutate({ r, action: 'revoke' })}>
              Revogar
            </Button>
          )}
        </div>
      ))}
      {accepting && (
        <AcceptDialog
          request={accepting}
          onClose={() => setAccepting(null)}
          onDone={() => {
            setAccepting(null);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

function AcceptDialog({ request: r, onClose, onDone }: { request: OpenProofRequest; onClose: () => void; onDone: () => void }) {
  const choices = [
    ...r.ownApps.map((a) => ({ kind: 'own' as const, appId: a.id, label: `App da oficina: ${a.label}` })),
    ...(r.appFields ? [{ kind: 'new' as const, appId: undefined, label: 'Cadastrar o aplicativo agora' }] : []),
  ];
  const [choice, setChoice] = useState(0);
  const [values, setValues] = useState<Record<string, string>>({});
  const [days, setDays] = useState(7);
  const fields = r.appFields ?? [];
  const picked = choices[choice];
  const accept = useMutation({
    mutationFn: () =>
      postJson(
        `${CONNECTIONS_URL}/proof-requests/${r.id}/accept`,
        picked!.kind === 'own' ? { appId: picked!.appId, days } : { fields: Object.fromEntries(fields.map((f) => [f.key, (values[f.key] ?? '').trim()])), days },
        'Não foi possível ceder o aplicativo.',
      ),
    onSuccess: onDone,
  });
  const ready = picked !== undefined && (picked.kind === 'own' || complete(fields, values));
  return (
    <Dialog open onOpenChange={(o) => !accept.isPending && !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle className="text-lg font-semibold">Ceder o aplicativo para provar {r.connectorName}</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          A plataforma autoriza uma conta de teste dela com o seu aplicativo, só para provar o conector, e a revoga ao fim. A chave continua guardada para a oficina, e
          você pode revogar a cessão a qualquer momento.
        </DialogDescription>
        <div className="mt-4 space-y-4">
          {choices.length === 0 && <p className="text-sm text-red-900">Este pedido não pode mais ser aceito. Peça um novo à plataforma.</p>}
          {choices.length > 1 && (
            <label htmlFor="cx-proof-app" className="block space-y-1 text-sm">
              <span className="font-medium">Aplicativo</span>
              <select id="cx-proof-app" className="h-9 w-full rounded-md border bg-transparent px-3 text-sm" value={choice} onChange={(e) => setChoice(Number(e.target.value))}>
                {choices.map((o, i) => (
                  <option key={`${o.kind}-${o.appId ?? i}`} value={i}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {picked?.kind === 'new' && (
            <div className="space-y-3 rounded-lg border p-3">
              {r.redirectUri && <CopyField label="Endereço de retorno (URI de redirect) do aplicativo" value={r.redirectUri} />}
              <FieldInputs idPrefix="cx-proof-app" fields={fields} values={values} onChange={setValues} />
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <LockKeyhole aria-hidden className="size-3.5" /> A chave secreta vai cifrada para a plataforma e não volta para a tela.
              </p>
            </div>
          )}
          {picked && (
            <label htmlFor="cx-proof-days" className="block space-y-1 text-sm">
              <span className="font-medium">Prazo da cessão</span>
              <select id="cx-proof-days" className="h-9 w-full rounded-md border bg-transparent px-3 text-sm" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? '1 dia' : `${d} dias`}
                  </option>
                ))}
              </select>
            </label>
          )}
          {accept.isError && (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-900">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {accept.error.message}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={accept.isPending} onClick={onClose}>
              Cancelar
            </Button>
            <Button type="button" disabled={!ready || accept.isPending} onClick={() => accept.mutate()}>
              {accept.isPending && <Loader2 aria-hidden className="animate-spin" />} Ceder
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
