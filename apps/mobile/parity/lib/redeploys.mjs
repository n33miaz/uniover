import { compareRecords } from './compare.mjs';

export const DEFAULT_MAX_REDEPLOYS = 3;

/** The pages could not be compared, which is not the same as a difference. */
export class SiteKeptChanging extends Error {}

/** One for the whole run: how many times the site changed under the reading, and the limit. */
export const createRedeploys = (limit = DEFAULT_MAX_REDEPLOYS) => ({ limit, count: 0 });

/** The commit that the site at `origin` serves now, or `undefined` when it answers with an error. */
export async function readCommit(origin) {
  const response = await fetch(new URL('/health/version', origin), {
    signal: AbortSignal.timeout(60_000),
  });
  return response.ok ? (await response.json()).commit : undefined;
}

const versionsOf = ({ commitBefore, commit }) =>
  commitBefore === commit ? `${commit}` : `${commitBefore} -> ${commit}`;

/**
 * Compares `pages` in pairs of one version. `readPairs(pages, reading)` reads them on both sides and returns, for each
 * one, `{ web, app, notes }`. Only the pages that a deploy caught are read again, once the site is stable: a difference
 * in the same version is final.
 */
export async function comparePages(
  pages,
  { readPairs, waitForStableSite, redeploys, boxTolerance },
) {
  const results = new Map(pages.map(({ name }) => [name, { route: name, notes: [] }]));
  const log = [];
  let pending = pages;
  for (let reading = 0; pending.length; reading++) {
    await waitForStableSite();
    const pairs = await readPairs(pending, reading);
    const changed = [];
    let different = false;
    for (const [index, page] of pending.entries()) {
      const { web, app, notes } = pairs[index];
      const result = results.get(page.name);
      if (new Set([web.commitBefore, web.commit, app.commitBefore, app.commit]).size === 1) {
        result.differences = compareRecords(web, app, { boxTolerance });
        result.notes.push(...notes);
        different ||= result.differences.length > 0;
      } else {
        const lines = [`- ${versionsOf(web)}`, `+ ${versionsOf(app)}`];
        result.differences = [{ field: 'commit', lines }];
        changed.push(page);
      }
    }

    // A real difference already decides: another reading would only delay it, or hide it behind the limit.
    const again = changed.length > 0 && !different && ++redeploys.count <= redeploys.limit;
    for (const { name } of changed) {
      const { notes, differences } = results.get(name);
      const [web, app] = differences[0].lines.map((line) => line.slice(2));
      const outcome = again ? 'read again' : 'not compared';
      const note = `${outcome}: the browser read commit ${web} and the app read commit ${app}.`;
      notes.push(note);
      log.push(`- ${name}: ${note}`);
    }
    if (redeploys.count > redeploys.limit) {
      throw new SiteKeptChanging(
        `The site kept changing while its pages were read (the limit is ${redeploys.limit} new readings in a run). ` +
          `This is not a difference between the app and the site.\n\n${log.join('\n')}`,
      );
    }
    pending = again ? changed : [];
  }
  return [...results.values()];
}
