import { useId, useState } from 'react';
import { Flag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { playPolicyRequest } from '@/lib/play-policy-client';
import { REPORT_REASONS, isPrivateReport, type ReportKind, type ReportReason } from '../../../shared/play-policy';

export function ContentReportButton({ kind, target }: { kind: ReportKind; target: string }) {
  const { t } = useTranslation();
  const selectId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason | ''>('');
  const [pending, setPending] = useState(false);
  const [reported, setReported] = useState(false);
  const [error, setError] = useState<'limited' | 'failed' | null>(null);
  const label = t(kind === 'assistant' ? 'legal.report.answer' : kind === 'trip_summary' ? 'legal.report.summary' : 'legal.report.share');
  const privateTarget = isPrivateReport(kind);

  async function report(event: React.FormEvent) {
    event.preventDefault();
    if (!reason || pending) return;
    setError(null);
    setPending(true);
    try {
      await playPolicyRequest('content-reports', {
        method: 'POST', body: { kind, target, reason }, authenticated: privateTarget,
      });
      setReported(true);
      setOpen(false);
    } catch (error) {
      setError(error instanceof Error && error.message === 'too_many_requests' ? 'limited' : 'failed');
    } finally {
      setPending(false);
    }
  }

  if (reported) return <p className="mt-1 text-xs text-muted-foreground" role="status">{t('legal.report.sent')}</p>;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next); }}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost" className="gap-1.5 px-2 text-xs text-muted-foreground">
          <Flag className="size-3.5" aria-hidden="true" />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{t(kind === 'trip_summary' ? 'legal.report.summaryBody' : privateTarget ? 'legal.report.answerBody' : 'legal.report.shareBody')}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={report}>
          <div className="space-y-1">
            <label htmlFor={selectId} className="text-sm font-medium">{t('legal.report.reason')}</label>
            <select id={selectId} className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={reason} disabled={pending} onChange={(event) => {
                setReason(REPORT_REASONS.find((option) => option === event.target.value) ?? '');
              }}>
              <option value="">{t('legal.report.choose')}</option>
              {REPORT_REASONS.map((option) => <option key={option} value={option}>{t(`legal.report.reasons.${option}`)}</option>)}
            </select>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{t(`legal.report.${error}`)}</p>}
          <DialogFooter>
            <Button type="submit" disabled={!reason || pending}>{t('legal.report.send')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
