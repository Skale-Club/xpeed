import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { playPolicyRequest } from '@/lib/play-policy-client';
import { TERMS_VERSION } from '../../../shared/play-policy';

type Acceptance = { version: string; accepted: boolean };

export function TermsAcceptance() {
  const { user } = useAuth();
  return user ? <TermsPrompt key={user.id} /> : null;
}

function TermsPrompt() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'loading' | 'required' | 'accepted' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    playPolicyRequest<Acceptance>('terms-acceptance', { authenticated: true, signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setStatus(result.version === TERMS_VERSION ? result.accepted ? 'accepted' : 'required' : 'error');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('error');
      });
    return () => controller.abort();
  }, [attempt]);

  if (status === 'loading' || status === 'accepted') return null;

  async function accept() {
    setSaving(true);
    setFailed(false);
    try {
      const result = await playPolicyRequest<Acceptance>('terms-acceptance', {
        method: 'POST', body: { version: TERMS_VERSION }, authenticated: true,
      });
      if (result.version !== TERMS_VERSION || !result.accepted) throw new Error('unavailable');
      setStatus('accepted');
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside aria-label={t('legal.links.terms')} className="border-b border-border bg-card px-4 py-3 text-sm">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {status === 'error' ? (
          <>
            <p role="status">{t('legal.acceptance.failed')}</p>
            <Button size="sm" variant="outline" onClick={() => {
              setStatus('loading');
              setAttempt((previous) => previous + 1);
            }}>{t('legal.acceptance.retry')}</Button>
          </>
        ) : (
          <>
            <div>
              <p>{t('legal.acceptance.body')}</p>
              <Link className="font-medium text-primary underline underline-offset-2" to="/terms">{t('legal.links.terms')}</Link>
              {failed && <p role="alert" className="mt-1 text-destructive">{t('legal.acceptance.failed')}</p>}
            </div>
            <Button size="sm" disabled={saving} onClick={() => void accept()}>{t('legal.acceptance.agree')}</Button>
          </>
        )}
      </div>
    </aside>
  );
}

