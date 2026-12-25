import { describe, expect, it } from 'vitest';
import { detectFlakes } from '../../../src/core/flaky/detect.js';
import { CFG, makeInput, NOW } from './build.js';

const statsOf = (input: Parameters<typeof detectFlakes>[0], id = 't') =>
  detectFlakes(input, CFG, NOW).stats.get(id);

describe('detectFlakes (03 §2.2)', () => {
  it('counts a retry flake: failed, then passed in the same run', () => {
    const b = makeInput();
    b.test('t');
    for (const r of ['r1', 'r2', 'r3']) {
      b.run(r);
      b.attempts(r, 't', ['passed']);
    }
    b.run('r4');
    b.attempts('r4', 't', ['failed', 'passed']);
    expect(statsOf(b.input)).toMatchObject({
      runs: 4,
      flakyRuns: 1,
      retryFlakes: 1,
      commitFlakes: 0,
    });
  });

  it('counts only the failed runs of a commit-flake group (4 passes + 1 fail → 1/5)', () => {
    const b = makeInput();
    b.test('t');
    for (const r of ['r1', 'r2', 'r3', 'r4']) {
      b.run(r, 'abc');
      b.attempts(r, 't', ['passed']);
    }
    b.run('r5', 'abc');
    b.attempts('r5', 't', ['failed', 'failed']);
    expect(statsOf(b.input)).toMatchObject({
      runs: 5,
      flakyRuns: 1,
      retryFlakes: 0,
      commitFlakes: 1,
      flakyRunIds: ['r5'],
    });
  });

  it('counts a retry flake and a commit flake on one SHA once each', () => {
    const b = makeInput();
    b.test('t');
    b.run('r1', 'abc');
    b.attempts('r1', 't', ['failed', 'passed']);
    b.run('r2', 'abc');
    b.attempts('r2', 't', ['failed']);
    expect(statsOf(b.input)).toMatchObject({
      runs: 2,
      flakyRuns: 2,
      retryFlakes: 1,
      commitFlakes: 1,
    });
  });

  it('does not group a pass and a fail on different SHAs', () => {
    const b = makeInput();
    b.test('t');
    b.run('r1', 'abc');
    b.attempts('r1', 't', ['passed']);
    b.run('r2', 'def');
    b.attempts('r2', 't', ['failed']);
    expect(statsOf(b.input)).toMatchObject({ runs: 2, flakyRuns: 0 });
  });

  it('never groups runs whose commit is unknown', () => {
    const b = makeInput();
    b.test('t');
    b.run('r1', 'unknown');
    b.attempts('r1', 't', ['passed']);
    b.run('r2', 'unknown');
    b.attempts('r2', 't', ['failed']);
    expect(statsOf(b.input)).toMatchObject({ runs: 2, flakyRuns: 0, commitFlakes: 0 });
  });

  it('ignores skipped runs, and counts test.fail() that fails as passed', () => {
    const b = makeInput();
    b.test('t');
    b.test('f', { expectedStatus: 'failed' });
    b.run('r1', 'abc');
    b.attempts('r1', 't', ['skipped']);
    b.attempts('r1', 'f', ['failed']);
    b.run('r2', 'abc');
    b.attempts('r2', 't', ['failed']);
    b.attempts('r2', 'f', ['failed']);
    expect(statsOf(b.input)).toMatchObject({ runs: 1, flakyRuns: 0 });
    expect(statsOf(b.input, 'f')).toMatchObject({ runs: 2, flakyRuns: 0 });
  });

  it('judges each run by the expected status stored with its attempts', () => {
    // test.fail() was added later: early failures were real, later ones expected.
    const b = makeInput();
    b.test('t');
    b.run('early', 'abc');
    b.attempts('early', 't', ['failed']);
    b.run('late', 'abc');
    b.attempts('late', 't', ['failed']);
    const late = b.input.attempts[1];
    if (late) late.expectedStatus = 'failed';
    expect(statsOf(b.input)).toMatchObject({
      runs: 2,
      flakyRuns: 1,
      commitFlakes: 1,
      flakyRunIds: ['early'],
    });
  });

  it('uses the outcome, not the literal last attempt (interrupted last attempt)', () => {
    const b = makeInput();
    b.test('t');
    b.run('r1', 'abc');
    b.attempts('r1', 't', ['failed', 'passed', 'interrupted']);
    expect(statsOf(b.input)).toMatchObject({ runs: 1, flakyRuns: 1, retryFlakes: 1 });
  });

  it('keeps runs that started exactly windowDays ago and drops older ones', () => {
    const b = makeInput();
    b.test('t');
    b.run('edge', 'a', 30);
    b.attempts('edge', 't', ['passed']);
    b.run('old', 'b', 30.001);
    b.attempts('old', 't', ['failed', 'passed']);
    expect(statsOf(b.input)).toMatchObject({ runs: 1, flakyRuns: 0 });
  });

  it('leaves out runs without a start time, with a warning', () => {
    const b = makeInput();
    b.test('t');
    b.run('r1', 'a', null);
    b.attempts('r1', 't', ['failed', 'passed']);
    b.run('r2', 'b', null);
    b.attempts('r2', 't', ['passed']);
    const { stats, warnings } = detectFlakes(b.input, CFG, NOW);
    expect(stats.get('t')).toMatchObject({ runs: 0, flakyRuns: 0 });
    expect(warnings).toEqual(['2 runs have no start time and are left out of the flaky window']);
  });

  it('gives tests without runs zero counts, and ignores attempts of unknown tests', () => {
    const b = makeInput();
    b.test('t');
    b.run('r1');
    b.attempts('r1', 'ghost', ['failed', 'passed']);
    const { stats } = detectFlakes(b.input, CFG, NOW);
    expect([...stats.keys()]).toEqual(['t']);
    expect(stats.get('t')).toMatchObject({ runs: 0, flakyRuns: 0, flakyRunIds: [] });
  });
});
