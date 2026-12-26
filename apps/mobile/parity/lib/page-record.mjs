import { readCommit } from './redeploys.mjs';

/** Runs inside the page, so it must not use anything from this module. */
function readPage() {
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
    moving,
    path: location.pathname + location.search,
    title: document.title,
    themeColor: themeColor?.content ?? null,
    assets,
    dom,
    landmarks,
  };
}

/** Reads the page until two readings `settleMs` apart are the same and still, or fails after `timeoutMs`. */
export async function readSettledPage(page, { settleMs, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let previous;
  while (Date.now() < deadline) {
    let current;
    try {
      const { moving, ...content } = await page.evaluate(readPage);
      current = moving ? undefined : content;
    } catch (error) {
      // A redirect in the middle of a reading destroys the context: read again.
      if (!/context was destroyed|navigat/i.test(error.message)) throw error;
    }
    if (current?.dom.length && JSON.stringify(current) === JSON.stringify(previous)) return current;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }
  throw new Error(`${page.url()} did not settle in ${timeoutMs} ms`);
}

/**
 * Opens a page of a setup in `page` and returns its page record. A deploy may arrive meanwhile: `commitBefore` is the
 * version from before the page opened, and `commit` the one from after it was read.
 */
export async function recordPage(page, base, { name, path, shows, open, gone }, options) {
  const commitBefore = await readCommit(base);
  await page.goto(new URL(path, base).href, { waitUntil: 'load', timeout: options.timeoutMs });
  await open?.(page, options);
  if (shows) await page.locator(shows).first().waitFor({ timeout: options.timeoutMs });
  if (gone) {
    await page.locator(gone).first().waitFor({ state: 'hidden', timeout: options.timeoutMs });
  }
  const content = await readSettledPage(page, options);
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
