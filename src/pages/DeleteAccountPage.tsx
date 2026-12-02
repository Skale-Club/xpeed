import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { BrandLogo } from '@/components/BrandLogo';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { ACCOUNT_DELETION_SUPPORT, DELETE_ACCOUNT_PATH, requestAccountDeletion } from '@/lib/account-deletion';
import { accountDeletionCopy } from '@/lib/account-deletion-copy';

function DeletionForm({ copy }: { copy: ReturnType<typeof accountDeletionCopy> }) {
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [receipt, setReceipt] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || sending || receipt) return;
    setSending(true);
    setFailed(false);
    try { setReceipt(await requestAccountDeletion()); }
    catch { setFailed(true); }
    finally { setSending(false); }
  }

  if (receipt) return (
    <div role="status" className="space-y-1">
      <p>{copy.received}</p>
      <p className="break-all font-mono text-sm">{receipt}</p>
    </div>
  );

  return (
    <form className="space-y-3" onSubmit={submit}>
      <label className="flex min-w-0 items-start gap-3">
        <input className="mt-1 size-4 shrink-0 accent-primary" type="checkbox" checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)} disabled={sending} required />
        <span>{copy.confirm}</span>
      </label>
      <Button type="submit" variant="destructive" disabled={!confirmed || sending} className="h-auto max-w-full whitespace-normal py-2">
        {sending ? copy.sending : copy.submit}
      </Button>
      {failed && <p role="alert">{copy.failed}</p>}
    </form>
  );
}

export default function DeleteAccountPage() {
  const { i18n } = useTranslation();
  const { user, loading } = useAuth();
  const copy = accountDeletionCopy(i18n.resolvedLanguage);
  return (
    <main className="mx-auto min-w-0 max-w-2xl space-y-5 px-4 py-8 [overflow-wrap:anywhere]">
      <div className="flex min-w-0 items-center gap-3">
        <BrandLogo alt="" />
        <h1 className="min-w-0 text-2xl font-semibold">{copy.title}</h1>
      </div>
      <p className="text-muted-foreground">{copy.scope}</p>
      <p className="text-muted-foreground">{copy.timing}</p>
      {loading ? <p role="status">{copy.loading}</p> : user ? (
        <div className="space-y-3">
          {(user.email || user.phone) && <p><span className="font-medium">{copy.account}</span> {user.email || user.phone}</p>}
          <DeletionForm key={user.id} copy={copy} />
        </div>
      ) : (
        <Button asChild className="h-auto max-w-full whitespace-normal py-2">
          <Link to={`/login?next=${encodeURIComponent(DELETE_ACCOUNT_PATH)}`}>{copy.signIn}</Link>
        </Button>
      )}
      <div className="space-y-2 border-t border-border pt-5">
        <p className="text-muted-foreground">{copy.fallback}</p>
        <a className="text-primary underline underline-offset-2" href={`mailto:${ACCOUNT_DELETION_SUPPORT}`}>{ACCOUNT_DELETION_SUPPORT}</a>
      </div>
      {user && <Link to="/settings" className="inline-block text-primary underline underline-offset-2">{copy.back}</Link>}
    </main>
  );
}
