import { describe, expect, it } from 'vitest';
import type { AuditAi } from '../../../src/core/report/model.js';
import { renderReviewChecklist, reviewChecklist } from '../../../src/core/report/review.js';

const used = [
  { task: 'report.summary', model: 'm1', version: 'v1' },
  { task: 'risk.rationale', model: 'm1', version: 'v1' },
];
const ai: AuditAi = {
  summary: ['a', 'b', 'c'],
  rationale: [
    { featureId: 'checkout', name: 'Checkout', tier: 'P0', source: 'ai', text: 'x', questions: [] },
    { featureId: 'admin', name: 'Admin', tier: 'P1', source: 'computed', text: 'y', questions: [] },
    {
      featureId: 'refunds',
      name: 'Refunds',
      tier: 'P1',
      source: 'ai',
      text: 'z',
      questions: ['q'],
    },
  ],
  used,
};

describe('reviewChecklist (03 §4.4: every AI section to review, in report order)', () => {
  it('lists the summary box, then each AI rationale; computed text apart (G2)', () => {
    const r = reviewChecklist(ai);
    expect(r.items).toEqual([
      {
        section: '1. Executive summary',
        what: '3 AI bullets',
        task: 'report.summary',
        model: 'm1',
        version: 'v1',
      },
      {
        section: '3. Rationale',
        what: 'Checkout (checkout), P0',
        task: 'risk.rationale',
        model: 'm1',
        version: 'v1',
      },
      {
        section: '3. Rationale',
        what: 'Refunds (refunds), P1',
        task: 'risk.rationale',
        model: 'm1',
        version: 'v1',
      },
    ]);
    expect(r.computed).toEqual(['3. Rationale for Admin (admin)']);
  });

  it('says 1 AI bullet, and leaves out an empty summary box', () => {
    expect(reviewChecklist({ ...ai, summary: ['a'] }).items[0]?.what).toBe('1 AI bullet');
    expect(reviewChecklist({ ...ai, summary: [] }).items.map((i) => i.section)).toEqual([
      '3. Rationale',
      '3. Rationale',
    ]);
  });

  it('prints a checkbox per item, the computed ones and the dropped count', () => {
    expect(renderReviewChecklist(reviewChecklist(ai), 2)).toBe(
      [
        'Review before sending (03 §4.4): 3 AI sections',
        '  [ ] 1. Executive summary: 3 AI bullets (report.summary, m1, prompt v1)',
        '  [ ] 3. Rationale: Checkout (checkout), P0 (risk.rationale, m1, prompt v1)',
        '  [ ] 3. Rationale: Refunds (refunds), P1 (risk.rationale, m1, prompt v1)',
        'Computed, no review needed: 3. Rationale for Admin (admin)',
        'Dropped by grounding: 2 (see --json ai.dropped)',
      ].join('\n'),
    );
  });

  it('with no AI text says so, and skips empty lines', () => {
    const none: AuditAi = { summary: [], rationale: [], used: [] };
    expect(renderReviewChecklist(reviewChecklist(none), 0)).toBe(
      'Review before sending: no AI text in this report.',
    );
    expect(renderReviewChecklist(reviewChecklist({ ...none, summary: ['a'], used }), 0)).toBe(
      'Review before sending (03 §4.4): 1 AI section\n  [ ] 1. Executive summary: 1 AI bullet (report.summary, m1, prompt v1)',
    );
  });
});
