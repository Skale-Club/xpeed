import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { playPolicyRequest } from '@/lib/play-policy-client';
import { isPrivateReport, type ReportKind, type ReportReason } from '../../../shared/play-policy';

interface Report {
  id: string;
  kind: ReportKind;
  reason: ReportReason;
  target: string;
  excerpt: string | null;
  lapId: string | null;
  sessionId: string | null;
}

export function ContentModerationQueue() {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<Report | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const queue = useQuery({
    queryKey: ['play-content-moderation'],
    queryFn: ({ signal }) => playPolicyRequest<{ reports: Report[] }>('content-reports', { authenticated: true, signal }),
    enabled: expanded,
    gcTime: 0,
    retry: false,
  });

  async function decide(report: Report, decision: 'dismiss' | 'disable') {
    setPending(true);
    setFailed(false);
    try {
      await playPolicyRequest('content-reports', {
        authenticated: true, method: 'PATCH', body: { id: report.id, decision },
      });
      setSelected(null);
      await queue.refetch();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle>{t('legal.queue.title')}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <Button size="sm" variant="outline" onClick={() => {
          if (expanded) void queue.refetch();
          else setExpanded(true);
        }} disabled={expanded && queue.isFetching}>{t('legal.queue.open')}</Button>
        {expanded && (queue.isError || failed) && <p role="alert">{t('legal.report.failed')}</p>}
        {expanded && queue.data?.reports.length === 0 && <p className="text-sm text-muted-foreground">{t('legal.queue.empty')}</p>}
        {expanded && queue.data && queue.data.reports.length > 0 && (
          <ul className="divide-y divide-border">
            {queue.data.reports.map((report) => (
              <li key={report.id} className="space-y-2 py-3 text-sm">
                <p className="font-medium">{t(`legal.queue.${report.kind}`)} · {t(`legal.report.reasons.${report.reason}`)}</p>
                {report.excerpt && <p className="whitespace-pre-wrap break-words">{report.excerpt}</p>}
                {report.kind === 'trip_share' && <Link className="underline" to={`/share/${report.target}?attachments=1`}>{t('legal.queue.inspect')}</Link>}
                {report.kind === 'racing_share' && <p className="break-all">{t('legal.queue.lap')} {report.lapId ?? report.sessionId ?? report.target}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => void decide(report, 'dismiss')}>{t('legal.queue.dismiss')}</Button>
                  {!isPrivateReport(report.kind) && <Button size="sm" variant="destructive" disabled={pending}
                    onClick={() => setSelected(report)}>{t('legal.queue.disable')}</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        <ConfirmDialog
          open={selected !== null}
          onOpenChange={(open) => { if (!open) setSelected(null); }}
          title={t('legal.queue.confirm')}
          description={t('legal.queue.confirmBody')}
          confirmLabel={t('legal.queue.disable')}
          onConfirm={() => { if (selected && !pending) void decide(selected, 'disable'); }}
        />
      </CardContent>
    </Card>
  );
}
