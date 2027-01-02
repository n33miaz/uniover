// The page that the installed app is on, on the emulator that adb sees and without network: each page of the site fails
// there, and the packaged page tells which one it was. The WebView of a development image answers DevTools.
//   node remote-page.mjs         prints the path that the app opened
//   node remote-page.mjs --open  goes to the remote first
import { execFileSync } from 'node:child_process';
import { openPage } from '../../../../tools/app-speed.mjs';

const WAIT_MS = 60_000;
const REMOTE = '/tv/';
const opens = process.argv.includes('--open');
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8' }).trim();
let port;

async function ask(expression) {
  // Inside the wait: on API 26 one question for the process, now and then, has no answer with the app open.
  port ??= adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${adb('shell', 'pidof', 'br.uniover.app')}`);
  const page = await openPage(port, (url) => url.endsWith('/offline.html'));
  try {
    return await page?.evaluate(expression);
  } finally {
    page?.close();
  }
}

const failed = 'document.readyState === "complete" && window.SITE_PAGE ? new URL(window.SITE_PAGE).pathname : ""';
const end = Date.now() + WAIT_MS;
let last;
let asked = !opens;
while (Date.now() < end) {
  try {
    const found = await ask(failed);
    if (found && !asked) {
      await ask(`setTimeout(() => location.assign(window.SITE_ORIGIN + '${REMOTE}')), true`);
      asked = true;
    } else if (found && (!opens || found === REMOTE)) {
      console.log(found);
      process.exit(0);
    }
  } catch (error) {
    last = error;
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}
console.error(`::error::the app did not show ${opens ? REMOTE : 'a page'} in ${WAIT_MS} ms`, last ?? '');
process.exit(1);
