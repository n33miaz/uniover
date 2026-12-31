import { readCommit } from './redeploys.mjs';

/** How long a reading waits, by default, for the files that the page loads on demand. */
export const DEFAULT_LOADS_MS = 30_000;

/** Runs inside the page, so it must not use anything from this module. */
async function readPage(idleWithinMs) {
  // The site asks for its next chunk in idle time. These callbacks run in order: after this one, a chunk that was
  // waiting for its turn has been asked for.
  const idle = await new Promise((resolve) =>
    requestIdleCallback(({ didTimeout }) => resolve(!didTimeout), { timeout: idleWithinMs }),
  );
  const clean = (text) =>
    text
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, '<time>');
  // Animation and encapsulation classes that Angular numbers at run time.
  const volatileClass = /^ng-(tns-|star-inserted$|trigger|animating$)/;
  // An element that fades in and out in a loop is visible, whatever its opacity is at this instant.
  const fading = (element) =>
    element !== null &&
    (element.getAnimations().some((animation) => animation.playState === 'running') ||
      fading(element.parentElement));
  const visible = (element) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      element.checkVisibility({ visibilityProperty: true }) &&
      (element.checkVisibility({ opacityProperty: true }) || fading(element))
    );
  };

  const dom = [];
  const walk = (element, depth) => {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(element.tagName)) return;
    // An element with no box of its own (display: contents, zero height) may still have visible children.
    const shown = visible(element);
    if (shown) {
      const classes = [...element.classList].filter((name) => !volatileClass.test(name)).sort();
      const role = element.getAttribute('role');
      const text = clean(
        [...element.childNodes]
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.data)
          .join(' '),
      );
      dom.push(
        [
          String(depth),
          element.tagName.toLowerCase(),
          role && `[role=${role}]`,
          classes.length > 0 && `.${classes.join('.')}`,
          text && JSON.stringify(text),
        ]
          .filter(Boolean)
          .join(' '),
      );
    }
    for (const child of (element.shadowRoot ?? element).children) walk(child, depth + 1);
  };
  walk(document.body, 0);

  const landmarkSelector =
    'header, nav, main, footer, aside, section, form, h1, h2, h3, dialog, ' +
    '[role=banner], [role=navigation], [role=main], [role=contentinfo], [role=dialog]';
  const counts = {};
  const landmarks = [...document.querySelectorAll(landmarkSelector)]
    .filter(visible)
    .map((element) => {
      const name = element.getAttribute('role') ?? element.tagName.toLowerCase();
      counts[name] = (counts[name] ?? -1) + 1;
      const box = element.getBoundingClientRect();
      const round = (value) => Math.round(value * 100) / 100;
      return {
        key: `${name}#${counts[name]}`,
        x: round(box.x),
        y: round(box.y),
        width: round(box.width),
        height: round(box.height),
      };
    });

  // Tags plus the chunks loaded on demand, which never become a tag.
  const addresses = [
    ...[...document.querySelectorAll('script[src]')].map((script) => script.src),
    ...[...document.querySelectorAll('link[rel~=stylesheet]')].map((link) => link.href),
    ...performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => /\.(js|css)(\?|$)/.test(name)),
  ];
  const assets = [
    ...new Set(
      addresses.map((address) => {
        const url = new URL(address);
        return url.origin === location.origin ? url.pathname + url.search : url.href;
      }),
    ),
  ].sort();

  const themeColor = [...document.querySelectorAll('meta[name=theme-color]')].find(
    (meta) => !meta.media || matchMedia(meta.media).matches,
  );
  // An entry animation often ends by changing a class: the page is still while none that ends is running.
  const moving = document
    .getAnimations()
    .some(
      (animation) =>
        animation.playState === 'running' &&
        animation.effect?.getComputedTiming().iterations !== Infinity,
    );
  return {
    idle,
    moving,
    path: location.pathname + location.search,
    title: document.title,
    themeColor: themeColor?.content ?? null,
    assets,
    dom,
    landmarks,
  };
}

/**
 * The addresses that `page` asked for from now on and that may still bring files: scripts and stylesheets until they
 * end, and calls until their answer starts (the site loads nothing ahead before the answers, and a stream never ends).
 */
function followLoads(page) {
  const loading = new Map();
  const isFile = (request) => ['script', 'stylesheet'].includes(request.resourceType());
  const isCall = (request) => ['fetch', 'xhr'].includes(request.resourceType());
  const started = (request) => {
    if (isFile(request) || isCall(request)) loading.set(request, request.url());
  };
  const ended = (request) => loading.delete(request);
  const answered = (response) => isCall(response.request()) && ended(response.request());
  const listeners = {
    request: started,
    requestfinished: ended,
    requestfailed: ended,
    response: answered,
  };
  for (const [event, listener] of Object.entries(listeners)) page.on(event, listener);
  return {
    loading,
    stop: () => {
      for (const [event, listener] of Object.entries(listeners)) page.off(event, listener);
    },
  };
}

/**
 * Reads the page until two readings `settleMs` apart are the same and still, or fails after `timeoutMs`. A reading counts
 * only when the page had idle time and nothing of `loading` is on its way; that wait fails after `loadsMs`.
 */
export async function readSettledPage(
  page,
  { settleMs, timeoutMs, loadsMs = DEFAULT_LOADS_MS },
  loading = new Map(),
) {
  const deadline = Date.now() + timeoutMs;
  const loadsDeadline = Date.now() + loadsMs;
  let previous;
  while (Date.now() < deadline) {
    let current;
    let waiting = [];
    try {
      const idleWithinMs = Math.max(settleMs, loadsDeadline - Date.now());
      const { idle, moving, ...content } = await page.evaluate(readPage, idleWithinMs);
      waiting = [...loading.values(), ...(idle ? [] : ['the page itself: it had no idle time'])];
      current = moving || waiting.length ? undefined : content;
    } catch (error) {
      // A redirect in the middle of a reading destroys the context: read again.
      if (!/context was destroyed|navigat/i.test(error.message)) throw error;
    }
    if (waiting.length && Date.now() >= loadsDeadline) {
      const list = waiting.join('\n');
      throw new Error(`${page.url()} was still loading after ${loadsMs} ms:\n${list}`);
    }
    if (current?.dom.length && JSON.stringify(current) === JSON.stringify(previous)) return current;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }
  throw new Error(`${page.url()} did not settle in ${timeoutMs} ms`);
}

/** For the two sides of one page: each one says which files it has and hears which ones the other has. */
export function pairSides() {
  const side = () => {
    let tell;
    const told = new Promise((resolve) => (tell = resolve));
    return { tell, told };
  };
  const [first, second] = [side(), side()];
  return [
    { tell: first.tell, other: second.told },
    { tell: second.tell, other: first.told },
  ];
}

/**
 * A page can be still and idle and yet about to ask for a file, after an answer that is no request. The files of the
 * other side say what to wait for: reads again until this side has them too. One that it never asks for is still missing
 * after `loadsMs`, and the comparison reports it.
 */
async function awaitFilesOf(partner, content, page, options, loading) {
  partner.tell(content.assets);
  const others = await partner.other;
  const deadline = Date.now() + (options.loadsMs ?? DEFAULT_LOADS_MS);
  let current = content;
  while (Date.now() < deadline && others.some((file) => !current.assets.includes(file))) {
    current = await readSettledPage(page, options, loading);
  }
  return current;
}

/**
 * Opens a page of a setup in `page` and returns its page record. A deploy may arrive meanwhile: `commitBefore` is the
 * version from before the page opened, and `commit` the one from after it was read.
 */
export async function recordPage(page, base, { name, path, shows, open, gone }, options) {
  const commitBefore = await readCommit(base);
  const { loading, stop } = followLoads(page);
  let content;
  try {
    await page.goto(new URL(path, base).href, { waitUntil: 'load', timeout: options.timeoutMs });
    await open?.(page, options);
    if (shows) await page.locator(shows).first().waitFor({ timeout: options.timeoutMs });
    if (gone) {
      await page.locator(gone).first().waitFor({ state: 'hidden', timeout: options.timeoutMs });
    }
    content = await readSettledPage(page, options, loading);
    if (options.partner) {
      content = await awaitFilesOf(options.partner, content, page, options, loading);
    }
  } finally {
    // After a failure the other side must not wait for an answer.
    options.partner?.tell([]);
    stop();
  }
  const commit = await page.evaluate(async () => {
    const response = await fetch('/health/version', { cache: 'no-store' });
    return response.ok ? (await response.json()).commit : `HTTP ${response.status}`;
  });
  return { route: name, commitBefore, commit, ...content };
}

/**
 * The app window grows behind the system bars a moment after the page loads: waits until three readings, one second
 * apart, are the same.
 */
export async function readStableEnvironment(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let previous;
  let equal = 1;
  while (Date.now() < deadline) {
    const current = await readEnvironment(page);
    equal = JSON.stringify(current) === JSON.stringify(previous) ? equal + 1 : 1;
    if (equal === 3) return current;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`the window of the app was still changing after ${timeoutMs} ms`);
}

/** Everything about the device that the browser side has to copy. */
export function readEnvironment(page) {
  return page.evaluate(() => {
    const probe = document.createElement('div');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      // Set through the object model: the site's content security policy refuses style attributes.
      probe.style.setProperty(`padding-${side}`, `env(safe-area-inset-${side})`);
    }
    probe.style.position = 'fixed';
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const insets = {
      top: parseFloat(style.paddingTop),
      right: parseFloat(style.paddingRight),
      bottom: parseFloat(style.paddingBottom),
      left: parseFloat(style.paddingLeft),
    };
    probe.remove();
    return {
      userAgent: navigator.userAgent,
      viewport: { width: innerWidth, height: innerHeight },
      screen: { width: screen.width, height: screen.height },
      deviceScaleFactor: devicePixelRatio,
      locale: navigator.language,
      timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
      colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'reduce'
        : 'no-preference',
      insets,
    };
  });
}
