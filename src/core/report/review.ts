// The review checklist `report audit --ai` prints (03 §4.4): every AI section must be read by the
// consultant before the report goes out. Computed text is listed apart; it is never AI (G2).
import type { AuditAi } from './model.js';

export interface ReviewItem {
  section: string;
  what: string;
  task: string;
  model: string;
  version: string;
}

export function reviewChecklist(ai: AuditAi): { items: ReviewItem[]; computed: string[] } {
  const by = (task: string) => {
    const u = ai.used.find((x) => x.task === task);
    return { task, model: u?.model ?? 'unknown', version: u?.version ?? 'unknown' };
  };
  const n = ai.summary.length;
  const items: ReviewItem[] = [];
  if (n > 0) {
    items.push({
      section: '1. Executive summary',
      what: `${String(n)} AI bullet${n === 1 ? '' : 's'}`,
      ...by('report.summary'),
    });
  }
  const label = (r: AuditAi['rationale'][number]) => `${r.name} (${r.featureId})`;
  for (const r of ai.rationale.filter((x) => x.source === 'ai')) {
    items.push({
      section: '3. Rationale',
      what: `${label(r)}, ${r.tier}`,
      ...by('risk.rationale'),
    });
  }
  const computed = ai.rationale
    .filter((x) => x.source === 'computed')
    .map((r) => `3. Rationale for ${label(r)}`);
  return { items, computed };
}

export function renderReviewChecklist(
  r: { items: ReviewItem[]; computed: string[] },
  dropped: number,
): string {
  const n = r.items.length;
  const lines =
    n === 0
      ? ['Review before sending: no AI text in this report.']
      : [
          `Review before sending (03 §4.4): ${String(n)} AI section${n === 1 ? '' : 's'}`,
          ...r.items.map(
            (i) => `  [ ] ${i.section}: ${i.what} (${i.task}, ${i.model}, prompt ${i.version})`,
          ),
        ];
  if (r.computed.length > 0) lines.push(`Computed, no review needed: ${r.computed.join('; ')}`);
  if (dropped > 0) lines.push(`Dropped by grounding: ${String(dropped)} (see --json ai.dropped)`);
  return lines.join('\n');
}
