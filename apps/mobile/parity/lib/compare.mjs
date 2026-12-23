import { createHash } from 'node:crypto';

export const DEFAULT_BOX_TOLERANCE = 2;
const EXACT_FIELDS = ['path', 'title', 'themeColor', 'commit'];
const BOX_SIDES = ['x', 'y', 'width', 'height'];

export const digest = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex');

/** Line diff by longest common subsequence: `-` is the browser, `+` is the app. */
export function diffLines(web, app) {
  const lengths = Array.from({ length: web.length + 1 }, () => new Uint32Array(app.length + 1));
  for (let i = web.length - 1; i >= 0; i--) {
    for (let j = app.length - 1; j >= 0; j--) {
      lengths[i][j] =
        web[i] === app[j]
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0;
  let j = 0;
  while (i < web.length || j < app.length) {
    if (i < web.length && j < app.length && web[i] === app[j]) {
      i++;
      j++;
    } else if (j === app.length || (i < web.length && lengths[i + 1][j] >= lengths[i][j + 1])) {
      lines.push(`- ${web[i++]}`);
    } else {
      lines.push(`+ ${app[j++]}`);
    }
  }
  return lines;
}

function compareLandmarks(web, app, tolerance) {
  const lines = [];
  const appBoxes = new Map(app.map((box) => [box.key, box]));
  for (const box of web) {
    const other = appBoxes.get(box.key);
    appBoxes.delete(box.key);
    if (!other) {
      lines.push(`- ${box.key}`);
      continue;
    }
    // Written as "not within" so that a missing or NaN number also counts as a difference.
    const moved = BOX_SIDES.filter((side) => !(Math.abs(box[side] - other[side]) <= tolerance));
    if (moved.length) {
      lines.push(
        `${box.key}: ${moved.map((side) => `${side} ${box[side]} -> ${other[side]}`).join(', ')}`,
      );
    }
  }
  for (const key of appBoxes.keys()) lines.push(`+ ${key}`);
  return lines;
}

/** Differences between the page record of the browser and that of the app; an empty list means they match. */
export function compareRecords(web, app, { boxTolerance = DEFAULT_BOX_TOLERANCE } = {}) {
  const differences = [];
  for (const field of EXACT_FIELDS) {
    if (web[field] !== app[field]) {
      differences.push({ field, lines: [`- ${web[field]}`, `+ ${app[field]}`] });
    }
  }
  if (digest(web.assets) !== digest(app.assets)) {
    differences.push({ field: 'assets', lines: diffLines(web.assets, app.assets) });
  }
  if (!web.dom.length || !app.dom.length) {
    // Two blank pages would otherwise be "equal".
    const lines = [`- ${web.dom.length} visible elements`, `+ ${app.dom.length} visible elements`];
    differences.push({ field: 'dom', lines });
  } else if (digest(web.dom) !== digest(app.dom)) {
    differences.push({ field: 'dom', lines: diffLines(web.dom, app.dom) });
  }
  const landmarks = compareLandmarks(web.landmarks, app.landmarks, boxTolerance);
  if (landmarks.length) differences.push({ field: 'landmarks', lines: landmarks });
  return differences;
}

/** Readable report of a list of `{ route, differences, notes }`. */
export function formatReport(results) {
  const lines = ['`-` is the mobile browser, `+` is the Android app.', ''];
  for (const { route, differences, notes = [] } of results) {
    lines.push(`## ${route}: ${differences.length ? 'DIFFERENT' : 'equal'}`, '');
    for (const note of notes) lines.push(`Note: ${note}`, '');
    for (const { field, lines: detail } of differences) {
      lines.push(`### ${field}`, '', '```diff', ...detail, '```', '');
    }
  }
  return lines.join('\n');
}
