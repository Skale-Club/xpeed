export const TERMS_VERSION = '2026-12-02';

export const REPORT_KINDS = ['assistant', 'trip_summary', 'trip_share', 'racing_share'] as const;
export const REPORT_REASONS = ['sexual', 'violence', 'hate', 'harassment', 'privacy', 'spam', 'other'] as const;
export type ReportKind = typeof REPORT_KINDS[number];
export type ReportReason = typeof REPORT_REASONS[number];


export function isPrivateReport(kind: ReportKind): boolean {
  return kind === 'assistant' || kind === 'trip_summary';
}
