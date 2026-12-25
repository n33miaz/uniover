#!/usr/bin/env node
// Measures how long the app takes to open, on the emulator or on the phone that adb sees.
//   node tools/app-speed.mjs [--apk [name=]app.apk]... [--runs 10] [--only first,cold,warm,return] [--out result.json]
// The times come from the log of Android and from the page itself, by DevTools, so the app has no code for this. More than
// one --apk alternates the builds inside each round, so a slow minute of the machine reaches all of them.
import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs, promisify } from 'node:util';

const APP = 'br.uniover.app';
const LAUNCH = `am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${APP}/.MainActivity`;
/** Takes the activity away and keeps the process: NEW_TASK and CLEAR_TASK. */
const NEW_ACTIVITY = '-f 0x10008000';
/** What the WebView of a development image reads. */
const FLAGS = '/data/local/tmp/webview-command-line';

export const OPTIONS = {
  apk: { type: 'string', multiple: true, default: [] },
  runs: { type: 'string', default: '10' },
  only: { type: 'string', default: 'first,cold,warm,return' },
  /** What only the finished start page has. */
  content: { type: 'string', default: 'app-root a[href]' },
  /** Where to tap, in parts of the screen: the empty margin of the page. */
  tap: { type: 'string', default: '0.01,0.5' },
  'away-ms': { type: 'string', default: '5000' },
  'settle-ms': { type: 'string', default: '4000' },
  'timeout-ms': { type: 'string', default: '90000' },
  /** Needed on a phone: the first opening removes the app with its account and paired TVs. */
  wipe: { type: 'boolean', default: false },
  out: { type: 'string' },
};

export const KINDS = {
  first: 'First opening after the installation',
  cold: 'Cold start, pages saved',
  warm: 'Warm start (process alive, new activity)',
  return: 'Return from the background',
};

/** The steps, in ms since Android accepted the intent. */
export const STEPS = {
  process: 'Process started',
  created: '`onCreate` ended',
  displayed: 'First frame (`TotalTime`)',
  asked: 'WebView ready, page asked',
  firstByte: 'First byte',
  firstPaint: 'First paint of the site',
  content: 'Content of the page',
  answered: 'A tap is answered',
};

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return undefined;
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

export function readLaunch(output) {
  const total = /^TotalTime: (\d+)/m.exec(output);
  if (!total) throw new Error(`the activity did not open:\n${output}`);
  return { displayed: Number(total[1]), state: /^LaunchState: (\w+)/m.exec(output)?.[1] };
}

/** `logcat -v epoch`: the last start of the app, its process and the end of its onCreate, in ms since 1970. */
export function readLog(log) {
  const at = (line) => Number(/^\s*(\d+\.\d+)/.exec(line)?.[1]) * 1000;
  const lines = log.split('\n');
  const from = lines.findLastIndex((line) => /START u\d+ .*MainActivity/.test(line) && line.includes(APP));
  if (from < 0) throw new Error('the log has no start of the app');
  const start = at(lines[from]);
  // Two buffers: the lines of one moment may come in any order, so the time decides.
  const after = (text) => at(lines.find((line) => text.test(line) && line.includes(APP) && at(line) >= start) ?? '');
  return { start, process: after(/am_proc_start/), created: after(/wm_on_create_called/) };
}

/** Everything in ms since the start. What did not happen, such as a new page on the return, stays out. */
export function stepsOf({ launch, log, page }) {
  const since = (time) => (Number.isFinite(time) && time ? Math.round(time - log.start) : undefined);
  const loaded = page.origin >= log.start;
  return {
    process: since(log.process),
    created: since(log.created),
    displayed: launch.displayed,
    asked: loaded ? since(page.origin) : undefined,
    firstByte: loaded ? since(page.firstByte) : undefined,
    firstPaint: since(page.firstPaint),
    content: since(page.content),
    answered: since(page.answered),
  };
}

export function table(results, kind) {
  const builds = Object.keys(results);
  const cell = (build, step) => {
    const values = (results[build][kind] ?? []).map((run) => run[step]).filter(Number.isFinite);
    return values.length ? `${Math.round(median(values))} (${Math.min(...values)} to ${Math.max(...values)})` : '-';
  };
  const runs = Math.max(...builds.map((build) => results[build][kind]?.length ?? 0));
  return [
    `### ${KINDS[kind]}, ${runs} runs`,
    '',
    `| Step, ms since the start: median (lowest to highest) | ${builds.join(' | ')} |`,
    `|---|${builds.map(() => '---:|').join('')}`,
    ...Object.entries(STEPS).map(([step, title]) => `| ${title} | ${builds.map((b) => cell(b, step)).join(' | ')} |`),
    '',
  ].join('\n');
}

/** Runs in the page. Resolves at the first tap it handles and draws once its content is there. */
function watchPage(selector, returning) {
  const now = () => performance.timeOrigin + performance.now();
  const seen = { url: location.href, origin: performance.timeOrigin, late: Boolean(document.querySelector(selector)) };
  const look = () => {
    if (!seen.content && document.querySelector(selector)) seen.content = now();
    return seen.content;
  };
  if (returning) {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) requestAnimationFrame(() => (seen.firstPaint ??= now()));
    });
  } else if (!look()) {
    new MutationObserver((_, observer) => look() && observer.disconnect()).observe(document, {
      childList: true,
      subtree: true,
    });
  }
  return new Promise((resolve) => {
    addEventListener(
      'pointerup',
      () => {
        if (document.hidden || (!returning && !look())) return;
        requestAnimationFrame(() =>
          setTimeout(async () => {
            if (seen.answered) return;
            seen.answered = now();
            if (!returning) {
              const [load] = performance.getEntriesByType('navigation');
              const painted = () => performance.getEntriesByName('first-paint')[0];
              // The browser tells of a paint some time after it.
              for (let i = 0; i < 40 && !painted(); i++) await new Promise((next) => setTimeout(next, 50));
              const paint = painted();
              seen.firstByte = seen.origin + load.responseStart;
              seen.firstPaint = paint && seen.origin + paint.startTime;
              seen.saved = Boolean(navigator.serviceWorker?.controller);
            }
            resolve(seen);
          }),
        );
      },
      true,
    );
  });
}

const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const adb = async (...args) => (await run('adb', args, { maxBuffer: 1 << 28 })).stdout.replaceAll('\r', '');
const shell = (command) => adb('shell', command);

async function until(what, timeoutMs, attempt) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try {
      const value = await attempt();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(20);
  }
  throw new Error(`${what} took more than ${timeoutMs} ms`, { cause: last });
}

/** One page of the WebView, by the DevTools protocol. */
export async function openPage(port, isPage) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = targets.find((one) => one.type === 'page' && isPage(one.url));
  if (!target) return undefined;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let last = 0;
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('DevTools refused'));
  });
  const evaluate = async (expression) => {
    const id = ++last;
    const answer = await new Promise((settle) => {
      const hear = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== id) return;
        socket.removeEventListener('message', hear);
        settle(message);
      };
      socket.addEventListener('message', hear);
      socket.addEventListener('close', () => settle({ error: { message: 'the page is gone' } }), { once: true });
      const params = { expression, awaitPromise: true, returnByValue: true };
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params }));
    });
    const problem = answer.error?.message ?? answer.result.exceptionDetails?.text;
    if (problem) throw new Error(problem);
    return answer.result.result.value;
  };
  return { evaluate, close: () => socket.close() };
}

export const watching = (selector, returning) => `(${watchPage})(${JSON.stringify(selector)}, ${returning})`;

async function measure(options) {
  const { siteOrigin } = JSON.parse(readFileSync(new URL('../app.config.json', import.meta.url), 'utf8'));
  const timeoutMs = Number(options['timeout-ms']);
  const kinds = options.only.split(',');
  const unknown = kinds.filter((kind) => !KINDS[kind]);
  if (unknown.length) throw new Error(`--only takes ${Object.keys(KINDS)}, not ${unknown}`);
  const emulator = /1/.test(await shell('getprop ro.kernel.qemu; getprop ro.boot.qemu'));
  if (!emulator && !options.wipe && (options.apk.length || kinds.includes('first'))) {
    throw new Error('On a phone this would remove the app with its account and paired TVs: use --wipe, or --only cold,warm,return.');
  }
  if (kinds.includes('first') && !options.apk.length) throw new Error('--apk is needed for the first opening.');
  const builds = options.apk.length
    ? options.apk.map((apk) => (apk.includes('=') ? apk.split(/=(.*)/) : ['app', apk]))
    : [['installed', undefined]];

  const size = /(\d+)x(\d+)\s*$/.exec((await shell('wm size')).trim());
  // The first drawing of a page takes seconds on a GPU made of software, and Android closes the app in the meantime. The
  // WebView draws without it here; a phone keeps its own GPU.
  if (emulator) await shell(`echo "webview --disable-gpu-rasterization" > ${FLAGS}; chmod 644 ${FLAGS}`);
  const [x, y] = options.tap.split(',').map((part, axis) => Math.round(part * size[axis + 1]));
  await shell('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard; settings put global hide_error_dialogs 1');

  let forwarded = {};
  async function attach(since) {
    const pid = (await shell(`pidof ${APP} || true`)).trim();
    if (!pid) return undefined;
    // One forward for each process, kept while it lives: taking it away also ends the connection.
    if (pid !== forwarded.pid) {
      if (forwarded.pid) await adb('forward', '--remove', `tcp:${forwarded.port}`).catch(() => {});
      forwarded = { pid, port: (await adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`)).trim() };
    }
    const page = await openPage(forwarded.port, (url) => url.startsWith(siteOrigin));
    if (page && (await page.evaluate('performance.timeOrigin')) >= since) return page;
    page?.close();
    return undefined;
  }

  async function tapUntil(answer) {
    let answered = false;
    const stop = answer.finally(() => (answered = true)).catch(() => {});
    while (!answered) await Promise.all([shell(`input tap ${x} ${y}`), sleep(50)]);
    await stop;
  }

  async function open(kind) {
    if (kind === 'cold') await shell(`am force-stop ${APP}`);
    if (kind === 'cold') await sleep(1000);
    const since = Number(await shell('date +%s')) * 1000;
    let page;
    let watched;
    if (kind === 'return') {
      page = await until('the open page', timeoutMs, () => attach(0));
      watched = page.evaluate(watching(options.content, true));
      watched.catch(() => {});
      await shell('input keyevent KEYCODE_HOME');
      await sleep(Number(options['away-ms']));
    }
    const launched = shell(`${LAUNCH} ${kind === 'warm' ? NEW_ACTIVITY : ''}`);
    launched.catch(() => {});
    // A page replaced while it is watched, such as the first one of a new version of the site, is watched again.
    watched ??= until('the page', timeoutMs, async () => {
      page = await attach(since);
      return page?.evaluate(watching(options.content, false));
    });
    const launch = readLaunch(await launched);
    const late = sleep(timeoutMs).then(() => Promise.reject(new Error(`no tap was answered in ${timeoutMs} ms`)));
    const answer = Promise.race([watched, late]);
    late.catch(() => {});
    await tapUntil(answer);
    const seen = await answer;
    const log = readLog(await adb('logcat', '-d', '-v', 'epoch', '-b', 'system,events', '-T', `${since / 1000}.000`));
    if (kind === 'first') await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
    page.close();
    return { ...stepsOf({ launch, log, page: seen }), state: launch.state, saved: seen.saved, late: seen.late, url: seen.url };
  }

  const results = Object.fromEntries(builds.map(([name]) => [name, {}]));
  for (let round = 1; round <= Number(options.runs); round++) {
    for (const [name, apk] of builds) {
      if (apk) {
        await adb('uninstall', APP).catch(() => {});
        await adb('install', apk);
        await sleep(2000);
      }
      // The pages are saved by the first opening, measured or not.
      for (const kind of new Set(apk ? ['first', ...kinds] : ['cold', ...kinds])) {
        const steps = await open(kind);
        await sleep(Number(options['settle-ms']));
        if (kinds.includes(kind)) (results[name][kind] ??= []).push(steps);
        console.error(`${round} ${name} ${kind} ${JSON.stringify(steps)}`);
      }
    }
  }
  const phone = (await shell('getprop ro.product.model; getprop ro.build.version.release; dumpsys webviewupdate | grep -m1 "Current WebView package"')).trim();
  return { device: phone.split('\n').map((line) => line.trim()), results };
}

if (import.meta.main ?? process.argv[1]?.endsWith('app-speed.mjs')) {
  const { values } = parseArgs({ options: OPTIONS });
  const measured = await measure(values);
  const text = [
    `Device: ${measured.device.join(', ')}`,
    '',
    ...values.only.split(',').map((kind) => table(measured.results, kind)),
  ].join('\n');
  console.log(text);
  if (values.out) writeFileSync(values.out, JSON.stringify(measured, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  process.exit(0);
}
