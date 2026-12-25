import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { KINDS, STEPS, median, readLaunch, readLog, stepsOf, table } from '../tools/app-speed.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const LOG = `
1766666600.000  1000  1200 I am_proc_start: [0,900,10200,br.uniover.app,next-top-activity,{br.uniover.app/br.uniover.app.MainActivity}]
1766666700.120   900   900 I wm_on_create_called: [1,br.uniover.app.MainActivity,performCreate,870]
1766666700.030  1000  1200 I am_proc_start: [0,901,10200,br.uniover.app,next-top-activity,{br.uniover.app/br.uniover.app.MainActivity}]
1766666600.000  1000  1200 I ActivityTaskManager: START u0 {cmp=br.uniover.app/.MainActivity} with LAUNCH_SINGLE_TASK
1766666700.000  1000  1200 I ActivityTaskManager: START u0 {cmp=br.uniover.app/.MainActivity} with LAUNCH_SINGLE_TASK
1766666700.050  1000  1200 I ActivityTaskManager: START u0 {cmp=com.other/.MainActivity} with LAUNCH_SINGLE_TASK
`;
const launch = readLaunch('Status: ok\nLaunchState: COLD\nTotalTime: 812\nWaitTime: 830\n');

test('the median ignores what was not measured', () => {
  assert.equal(median([9, 1, undefined, 5]), 5);
  assert.equal(median([1, 2, 3, 10]), 2.5);
  assert.equal(median([undefined]), undefined);
});

test('a launch that failed is not a time', () => {
  assert.deepEqual(launch, { displayed: 812, state: 'COLD' });
  assert.throws(() => readLaunch('Error: Activity class does not exist.'), /did not open/);
});

test('the steps count from the last start of this app', () => {
  const log = readLog(LOG);
  assert.equal(log.start, 1766666700000);
  const page = { origin: log.start + 400, firstByte: log.start + 500, firstPaint: log.start + 640, answered: log.start + 1800 };
  const steps = stepsOf({ launch, log, page });
  assert.deepEqual(
    [steps.process, steps.created, steps.displayed, steps.asked, steps.firstByte, steps.firstPaint, steps.answered],
    [30, 120, 812, 400, 500, 640, 1800],
  );
  assert.throws(() => readLog('nothing here'), /no start/);
});

test('a return that keeps the page has no new page', () => {
  const log = readLog(LOG);
  const kept = stepsOf({ launch, log, page: { origin: log.start - 60000, firstPaint: log.start + 90, answered: log.start + 200 } });
  assert.equal(kept.asked, undefined);
  assert.equal(kept.firstByte, undefined);
  assert.equal(kept.answered, 200);
});

test('the table has a line for each step and a column for each build', () => {
  const text = table({ before: { cold: [{ asked: 300 }, { asked: 500 }] }, after: { cold: [{ asked: 200 }] } }, 'cold');
  assert.match(text, /Cold start, pages saved, 2 runs/);
  assert.match(text, /\| WebView ready, page asked \| 400 \(300 to 500\) \| 200 \(200 to 200\) \|/);
  assert.equal(text.match(/^\| /gm).length, Object.keys(STEPS).length + 1);
  assert.deepEqual(Object.keys(KINDS), ['first', 'cold', 'warm', 'return']);
});

test('the answer of a launch with no total time is shown in the error', () => {
  for (const output of ['', 'Status: timeout\nWaitTime: 10000\n', 'Status: ok\nTotalTime: \n']) {
    assert.throws(() => readLaunch(output), { message: `the activity did not open:\n${output}` });
  }
  assert.deepEqual(readLaunch('TotalTime: 640\n'), { displayed: 640, state: undefined });
});

test('a log with only the start of another app has no start', () => {
  assert.throws(() => readLog(''), /no start/);
  assert.throws(() => readLog('1766666700.000 I ActivityTaskManager: START u0 {cmp=com.other/.MainActivity}'), /no start/);
});

test('a line the log lost leaves its step out', () => {
  // Only the lines of the earlier start: the process and the onCreate of the last one are not there.
  const log = readLog(`
--------- beginning of system
1766666600.010 I am_proc_start: [0,900,10200,br.uniover.app]
1766666600.090 I wm_on_create_called: [1,br.uniover.app.MainActivity]
a line cut in the mid
1766666700.000 I ActivityTaskManager: START u0 {cmp=br.uniover.app/.MainActivity}
1766666700.040 I am_proc_start: [0,950,10300,com.other]
`);
  const steps = stepsOf({ launch, log, page: { origin: log.start + 400 } });
  assert.equal(steps.process, undefined);
  assert.equal(steps.created, undefined);
  assert.equal(steps.asked, 400);
});

test('what the page did not see is left out, not counted as zero', () => {
  const log = readLog(LOG);
  const steps = stepsOf({ launch, log, page: { origin: log.start + 400.4, firstPaint: 0, content: NaN } });
  assert.equal(steps.asked, 400);
  for (const step of ['firstByte', 'firstPaint', 'content', 'answered']) assert.equal(steps[step], undefined, step);
});

test('the median takes numbers only and leaves the samples in order', () => {
  const samples = [30, NaN, 10, Infinity, null, '5', 20];
  assert.equal(median(samples), 20);
  assert.deepEqual(samples, [30, NaN, 10, Infinity, null, '5', 20]);
  assert.equal(median([]), undefined);
});

test('the table sums up only the samples it has', () => {
  const text = table(
    {
      before: { warm: [{ asked: 101 }, {}, { asked: 104 }] },
      after: { warm: [{ asked: undefined }] },
      broken: {},
    },
    'warm',
  );
  assert.match(text, /, 3 runs/);
  assert.match(text, /\| WebView ready, page asked \| 103 \(101 to 104\) \| - \| - \|/);
  assert.match(text, /\| A tap is answered \| - \| - \| - \|/);
});

test('the workflow starts by hand only and reads no secret', () => {
  const workflow = read('../../.github/workflows/app-speed.yml');
  const events = workflow.slice(workflow.indexOf('\non:\n') + 5, workflow.indexOf('\npermissions:'));
  assert.deepEqual(events.match(/^ {2}\w+/gm), ['  workflow_dispatch']);
  assert.doesNotMatch(workflow, /secrets\./);
  assert.match(workflow, /tools\/app-speed\.mjs/);
});

test('what shows before the first paint has the background of the site', () => {
  const site = read('../web/src/index.html');
  const colorOf = (scheme) =>
    site.match(new RegExp(`<meta name="theme-color" media="\\(prefers-color-scheme: ${scheme}\\)" content="([^"]+)"`))[1];
  const appColor = (folder) =>
    read(`android/app/src/main/res/${folder}/page.xml`).match(/name="page_background">([^<]+)</)[1].toLowerCase();
  assert.equal(appColor('values'), colorOf('light'));
  assert.equal(appColor('values-night'), colorOf('dark'));
});
