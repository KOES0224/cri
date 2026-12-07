import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APPLICANT_STEP_TEXT, PIPELINE_STEPS, STEP_META, countSteps, isAllowedPair, isPipelineStep, stepFields, stepOf, stepWhere, timelineKey, timelineStatus, type PipelineStep } from '../src/lib/application-pipeline';

/** Evaluates the subset of Prisma where-shapes stepWhere produces, so the query and stepOf can be compared. */
function matches(where: any, row: { status: string; stage: string }): boolean {
  if (where.OR) return where.OR.some((part: any) => matches(part, row));
  return Object.entries(where).every(([field, condition]: [string, any]) => {
    const value = (row as Record<string, string>)[field];
    if (typeof condition === 'string') return value === condition;
    if (condition.notIn) return !condition.notIn.includes(value);
    if (condition.in) return condition.in.includes(value);
    if ('not' in condition) return value !== condition.not;
    throw new Error(`unsupported condition on ${field}`);
  });
}

test('the six steps and their status/stage pairs', () => {
  assert.deepEqual(PIPELINE_STEPS, ['APPLIED', 'SCREENED', 'INTERVIEWED', 'OFFERED', 'ENROLLED', 'NOT_ACCEPTED']);
  assert.deepEqual(stepFields('APPLIED'), { status: 'PENDING', stage: 'REVIEW' });
  assert.deepEqual(stepFields('SCREENED'), { status: 'PENDING', stage: 'INTERVIEW' });
  assert.deepEqual(stepFields('INTERVIEWED'), { status: 'PENDING', stage: 'INTERVIEWED' });
  assert.deepEqual(stepFields('OFFERED'), { status: 'ACCEPTED', stage: 'PAYMENT' });
  assert.deepEqual(stepFields('ENROLLED'), { status: 'ACCEPTED', stage: 'ENROLLED' });
  assert.deepEqual(stepFields('NOT_ACCEPTED'), { status: 'REJECTED', stage: 'REJECTED' });
  for (const step of PIPELINE_STEPS) {
    const { status, stage } = stepFields(step);
    assert.equal(stepOf(status, stage), step, `round trip ${step}`);
    assert.equal(isAllowedPair(status, stage), true);
  }
  assert.deepEqual(PIPELINE_STEPS.map(step => STEP_META[step].label), ['Applied', 'Passed screening', 'Interview done', 'Passed interview', 'Enrolled', 'Not accepted']);
  assert.deepEqual(PIPELINE_STEPS.map(step => STEP_META[step].ko), ['지원', '1차 서류 합격', '인터뷰 완료', '2차 인터뷰 합격', '등록 완료', '불합격']);
  assert.equal(isPipelineStep('SCREENED'), true);
  assert.equal(isPipelineStep('WITHDRAWN'), false);
  assert.equal(isPipelineStep(undefined), false);
});

test('odd pairs from older rows land on one sensible step', () => {
  // The decision field wins when it is set.
  assert.equal(stepOf('REJECTED', 'REVIEW'), 'NOT_ACCEPTED');
  assert.equal(stepOf('REJECTED', 'PAYMENT'), 'NOT_ACCEPTED');
  assert.equal(stepOf('ACCEPTED', 'REVIEW'), 'OFFERED');
  assert.equal(stepOf('ACCEPTED', 'INTERVIEW'), 'OFFERED');
  assert.equal(stepOf('ACCEPTED', 'REJECTED'), 'OFFERED');
  // A pending decision reads the stage: payment and enrollment come after an acceptance, never before the interview.
  assert.equal(stepOf('PENDING', 'PAYMENT'), 'OFFERED');
  assert.equal(stepOf('PENDING', 'ENROLLED'), 'ENROLLED');
  assert.equal(stepOf('PENDING', 'REJECTED'), 'NOT_ACCEPTED');
  assert.equal(stepOf('PENDING', null), 'APPLIED');
  assert.equal(stepOf('PENDING', 'SOMETHING'), 'APPLIED');
  assert.equal(stepOf('UNKNOWN', 'INTERVIEW'), 'SCREENED');
  assert.equal(stepOf(null, undefined), 'APPLIED');
  // Only the six written pairs are accepted together.
  assert.equal(isAllowedPair('PENDING', 'PAYMENT'), false);
  assert.equal(isAllowedPair('ACCEPTED', 'INTERVIEW'), false);
  assert.equal(isAllowedPair('REJECTED', 'REVIEW'), false);
});

test('stepWhere selects exactly the rows stepOf puts on each step', () => {
  const statuses = ['PENDING', 'ACCEPTED', 'REJECTED', 'ODD'];
  const stages = ['REVIEW', 'INTERVIEW', 'INTERVIEWED', 'PAYMENT', 'ENROLLED', 'REJECTED', 'ODD'];
  for (const status of statuses) for (const stage of stages) {
    const hits = PIPELINE_STEPS.filter(step => matches(stepWhere(step), { status, stage }));
    assert.deepEqual(hits, [stepOf(status, stage)], `${status} + ${stage}`);
  }
});

test('countSteps sums groupBy rows per step', () => {
  const counts = countSteps([
    { status: 'PENDING', stage: 'REVIEW', count: 3 },
    { status: 'PENDING', stage: 'PAYMENT', count: 1 },
    { status: 'ACCEPTED', stage: 'PAYMENT', count: 2 },
    { status: 'REJECTED', stage: 'REVIEW', count: 4 },
  ]);
  assert.deepEqual(counts, { APPLIED: 3, SCREENED: 0, INTERVIEWED: 0, OFFERED: 3, ENROLLED: 0, NOT_ACCEPTED: 4 });
});

test('applicant wording never shows the admissions labels', () => {
  for (const step of PIPELINE_STEPS) {
    const text = APPLICANT_STEP_TEXT[step as PipelineStep];
    assert.notEqual(text.badge, STEP_META[step].label);
    assert.doesNotMatch(`${text.badge} ${text.detail}`, /screening|SCREENED|PENDING|NOT_ACCEPTED|Passed interview/);
  }
  assert.equal(APPLICANT_STEP_TEXT.INTERVIEWED.detail, 'Interview completed — we will let you know the result.');
});

test('the applicant timeline follows the step and leaves steps an administrator waived alone', () => {
  assert.equal(timelineKey('Admissions Review'), 'review');
  assert.equal(timelineKey(' admissions interview '), 'interview');
  assert.equal(timelineKey('Final Decision'), 'decision');
  assert.equal(timelineKey('Application Submitted'), null);
  assert.equal(timelineKey('Custom step'), null);
  // Passed screening: review done, interview in progress.
  assert.equal(timelineStatus('SCREENED', 'review', 'IN_PROGRESS'), 'COMPLETED');
  assert.equal(timelineStatus('SCREENED', 'interview', 'UPCOMING'), 'IN_PROGRESS');
  assert.equal(timelineStatus('SCREENED', 'decision', 'UPCOMING'), null);
  // Interview done: decision in progress.
  assert.equal(timelineStatus('INTERVIEWED', 'interview', 'IN_PROGRESS'), 'COMPLETED');
  assert.equal(timelineStatus('INTERVIEWED', 'decision', 'UPCOMING'), 'IN_PROGRESS');
  // Decision made: everything completed.
  for (const step of ['OFFERED', 'ENROLLED'] as const) for (const key of ['review', 'interview', 'decision'] as const) assert.equal(timelineStatus(step, key, 'UPCOMING'), 'COMPLETED');
  // Declined: the interview that never happened is marked waived, one that happened stays completed.
  assert.equal(timelineStatus('NOT_ACCEPTED', 'interview', 'UPCOMING'), 'WAIVED');
  assert.equal(timelineStatus('NOT_ACCEPTED', 'interview', 'COMPLETED'), null);
  assert.equal(timelineStatus('NOT_ACCEPTED', 'decision', 'IN_PROGRESS'), 'COMPLETED');
  // Back to Applied: interview and decision reopen; a completed review is in progress again ("Under review"), and a
  // review staff have not started is left to them.
  assert.equal(timelineStatus('APPLIED', 'review', 'COMPLETED'), 'IN_PROGRESS');
  assert.equal(timelineStatus('APPLIED', 'review', 'UPCOMING'), null);
  assert.equal(timelineStatus('APPLIED', 'review', 'IN_PROGRESS'), null);
  assert.equal(timelineStatus('APPLIED', 'interview', 'IN_PROGRESS'), 'UPCOMING');
  // A step an administrator waived is never touched.
  assert.equal(timelineStatus('OFFERED', 'interview', 'WAIVED'), null);
  assert.equal(timelineStatus('SCREENED', 'interview', 'WAIVED', 'APPLIED'), null);
  assert.equal(timelineStatus('APPLIED', 'review', 'WAIVED', 'NOT_ACCEPTED'), null);
  // ...except the decline's own mark on the interview: leaving Not accepted lifts it, so it follows the step again.
  assert.equal(timelineStatus('APPLIED', 'interview', 'WAIVED', 'NOT_ACCEPTED'), 'UPCOMING');
  assert.equal(timelineStatus('SCREENED', 'interview', 'WAIVED', 'NOT_ACCEPTED'), 'IN_PROGRESS');
  assert.equal(timelineStatus('INTERVIEWED', 'interview', 'WAIVED', 'NOT_ACCEPTED'), 'COMPLETED');
  assert.equal(timelineStatus('OFFERED', 'interview', 'WAIVED', 'NOT_ACCEPTED'), 'COMPLETED');
});

test('decline by mistake, then reopen: the tracker ends up as if the decline never happened', () => {
  // Replays the workflow's sync over the four standard steps (src/lib/application-workflow.ts).
  let steps: Record<'review' | 'interview' | 'decision', string> = { review: 'IN_PROGRESS', interview: 'UPCOMING', decision: 'UPCOMING' };
  let at: PipelineStep = 'APPLIED';
  const move = (to: PipelineStep) => {
    const next = { ...steps };
    for (const key of ['review', 'interview', 'decision'] as const) next[key] = timelineStatus(to, key, steps[key], at) ?? steps[key];
    steps = next; at = to;
  };
  move('NOT_ACCEPTED');
  assert.deepEqual(steps, { review: 'COMPLETED', interview: 'WAIVED', decision: 'COMPLETED' });
  move('APPLIED');
  assert.deepEqual(steps, { review: 'IN_PROGRESS', interview: 'UPCOMING', decision: 'UPCOMING' }, 'matches "Under review"');
  move('SCREENED');
  assert.deepEqual(steps, { review: 'COMPLETED', interview: 'IN_PROGRESS', decision: 'UPCOMING' });
  move('INTERVIEWED');
  assert.deepEqual(steps, { review: 'COMPLETED', interview: 'COMPLETED', decision: 'IN_PROGRESS' });
  // Declined straight from Passed screening and reopened there: the interview is in progress again, not waived.
  steps = { review: 'COMPLETED', interview: 'IN_PROGRESS', decision: 'UPCOMING' }; at = 'SCREENED';
  move('NOT_ACCEPTED');
  move('SCREENED');
  assert.deepEqual(steps, { review: 'COMPLETED', interview: 'IN_PROGRESS', decision: 'UPCOMING' });
});
