'use client';

import { Check, Copy, ExternalLink, Loader2, LockKeyhole, Plug, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { type App, appChoices, type Connector, type Field } from '@/lib/connections';

export type ConnectInput = { label: string; uses: string[]; app: { kind: 'platform' } | { kind: 'own'; appId: string } | { kind: 'new'; fields: Record<string, string> } | null };

type Props = {
  connector: Connector;
  apps: App[];
  busy: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: ConnectInput) => void;
};

export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md border bg-muted px-2 py-1.5 text-xs">{value}</code>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            });
          }}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
    </div>
  );
}

export function FieldInputs({ fields, values, onChange, idPrefix }: { fields: Field[]; values: Record<string, string>; onChange: (v: Record<string, string>) => void; idPrefix: string }) {
  return (
    <>
      {fields.map((f) => (
        <label key={f.key} htmlFor={`${idPrefix}-${f.key}`} className="block space-y-1 text-sm">
          <span className="font-medium">{f.label}</span>
          <Input id={`${idPrefix}-${f.key}`} type={f.secret ? 'password' : 'text'} autoComplete="off" value={values[f.key] ?? ''} onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} />
          {f.hint && <span className="block text-xs text-muted-foreground">{f.hint}</span>}
        </label>
      ))}
    </>
  );
}

export const complete = (fields: Field[], values: Record<string, string>) => fields.filter((f) => f.required !== false).every((f) => (values[f.key] ?? '').trim() !== '');

/**
 * Conectar qualquer conector do catálogo, escrito para quem nunca mexeu com isso: o nome da conta, o que a plataforma vai fazer com ela (cada uso marcado é
 * o consentimento da pessoa) e, no OAuth, o app: o compartilhado da plataforma, um da oficina já cadastrado, ou o passo a passo para cadastrar um.
 */
export function ConnectDialog({ connector: c, apps, busy, error, onOpenChange, onSubmit }: Props) {
  const choices = appChoices(c, apps);
  const [label, setLabel] = useState('');
  const [uses, setUses] = useState<string[]>([]);
  const [choice, setChoice] = useState(0);
  const [appValues, setAppValues] = useState<Record<string, string>>({});
  const picked = choices[choice];
  const appFields = c.method === 'oauth2_code' ? c.appFields : [];
  const ready = label.trim() !== '' && uses.length > 0 && (c.method !== 'oauth2_code' || (picked !== undefined && (picked.kind !== 'new' || complete(appFields, appValues))));

  const submit = () => {
    const app: ConnectInput['app'] =
      c.method !== 'oauth2_code' || !picked
        ? null
        : picked.kind === 'platform'
          ? { kind: 'platform' }
          : picked.kind === 'own'
            ? { kind: 'own', appId: picked.appId! }
            : { kind: 'new', fields: Object.fromEntries(appFields.map((f) => [f.key, (appValues[f.key] ?? '').trim()])) };
    onSubmit({ label: label.trim(), uses, app });
  };

  return (
    <Dialog open onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle className="text-lg font-semibold">Conectar {c.presentation.name}</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">{c.presentation.description ?? `A autorização acontece no ${c.presentation.name}; o Fixer nunca vê a sua senha.`}</DialogDescription>

        <div className="mt-4 space-y-4">
          <label htmlFor="cx-label" className="block space-y-1 text-sm">
            <span className="font-medium">Nome da conta</span>
            <Input id="cx-label" maxLength={80} placeholder="ex.: Oficina Centro" value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">O que a plataforma vai fazer com esta conta</legend>
            {c.uses.map((u) => (
              <label key={u.consumer} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={uses.includes(u.consumer)} onChange={(e) => setUses(e.target.checked ? [...uses, u.consumer] : uses.filter((x) => x !== u.consumer))} />
                <span>
                  <span className="font-medium">{u.consumerLabel}</span>: {u.description}
                  <span className="block text-xs text-muted-foreground">{u.purposes.map((p) => `${p.label}${p.effect === 'read' ? ' (só leitura)' : ''}`).join(' · ')}</span>
                </span>
              </label>
            ))}
          </fieldset>

          {c.method === 'oauth2_code' && choices.length > 1 && (
            <label htmlFor="cx-app" className="block space-y-1 text-sm">
              <span className="font-medium">Aplicativo</span>
              <select id="cx-app" className="h-9 w-full rounded-md border bg-transparent px-3 text-sm" value={choice} onChange={(e) => setChoice(Number(e.target.value))}>
                {choices.map((o, i) => (
                  <option key={`${o.kind}-${o.appId ?? i}`} value={i}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {c.method === 'oauth2_code' && picked?.kind === 'new' && (
            <div className="space-y-3 rounded-lg border p-3">
              {c.presentation.portalUrl && (
                <a href={c.presentation.portalUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-brand underline-offset-4 hover:underline">
                  Abrir {c.presentation.portalName ?? 'o painel do provedor'} <ExternalLink aria-hidden className="size-3.5" />
                </a>
              )}
              {(c.presentation.steps ?? []).length > 0 && (
                <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
                  {(c.presentation.steps ?? []).map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              )}
              <CopyField label="Endereço de retorno (URI de redirect) do aplicativo" value={c.redirectUri} />
              {c.presentation.permissions && <p className="text-xs text-muted-foreground">{c.presentation.permissions}</p>}
              <FieldInputs idPrefix="cx-app" fields={appFields} values={appValues} onChange={setAppValues} />
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <LockKeyhole aria-hidden className="size-3.5" /> A chave secreta vai cifrada para a plataforma e não volta para a tela.
              </p>
            </div>
          )}

          {error && (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-900">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="button" disabled={!ready || busy} onClick={submit}>
              {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Plug aria-hidden />} {c.method === 'oauth2_code' ? `Autorizar no ${c.presentation.name}` : 'Continuar'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
