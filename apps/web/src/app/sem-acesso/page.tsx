import { ShieldOff } from 'lucide-react';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { getBranding } from '@/lib/branding';
import { getOrgContext } from '@/lib/org-server';

/**
 * Quem autenticou mas não entra em nenhuma oficina. O Keycloak só autentica (a mesma conta serve a vários produtos da Max Gateway); o acesso ao Fixer é
 * decidido pelo control plane (papel no Fixer, licença da conta, membro ativo) e lido pela API. Ganhou acesso depois: volta ao painel.
 */
export default async function NoAccessPage() {
  const session = (await auth()) as { error?: string; user?: { email?: string | null } } | null;
  if (!session || session.error) redirect('/login');
  const { noAccess } = await getOrgContext();
  if (!noAccess) redirect('/');

  const b = getBranding();
  return (
    <main className="grid min-h-screen place-items-center px-6 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex items-center gap-3">
          {b.logoUrl && <img src={b.logoUrl} alt={b.logoHasName ? b.displayName : ''} className={b.logoHasName ? 'h-14 w-auto rounded-lg bg-brand-secondary px-3' : 'h-9 w-auto'} />}
          {!b.logoHasName && <span className="text-xl font-bold text-slate-900">{b.displayName}</span>}
        </div>

        <span className="grid size-12 place-items-center rounded-xl bg-slate-100 text-slate-500">
          <ShieldOff className="size-6" />
        </span>
        <h1 className="mt-4 text-2xl font-bold text-slate-900">Sem acesso ao {b.displayName}</h1>
        <p className="mt-2 text-slate-500">
          {session.user?.email ? <>A conta <span className="font-medium text-slate-700">{session.user.email}</span> entrou, mas</> : 'Sua conta entrou, mas'} não
          participa de nenhuma oficina com acesso ativo. Peça a quem administra a oficina para incluir você na equipe, ou confira se a assinatura está em dia.
        </p>

        <form className="mt-8" action="/logout" method="post">
          <button className="w-full rounded-xl bg-card px-4 py-3 text-sm font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 transition hover:ring-brand focus-visible:ring-2 focus-visible:ring-brand">
            Sair e entrar com outra conta
          </button>
        </form>
      </div>
    </main>
  );
}
