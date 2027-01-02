import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const read = (path) => readFileSync(join(root, path), 'utf8');
const main = 'android/app/src/main';

const origin = () => new URL(JSON.parse(read('app.config.json')).siteOrigin);
const config = () => require(join(root, 'capacitor.config.js'));

test('the shell opens the site origin over https', () => {
  const { server } = config();
  assert.equal(server.url, JSON.parse(read('app.config.json')).siteOrigin);
  assert.equal(origin().protocol, 'https:');
  assert.equal(server.url, origin().origin);
  assert.equal(server.androidScheme, 'https');
  assert.equal(server.errorPath, 'offline.html');
  assert.equal(server.resolveServiceWorkerRequests, false);
  assert.equal(server.allowNavigation, undefined);
});

test('the installed app is named UniOver and keeps its id', () => {
  const { appId, appName } = config();
  assert.equal(appName, 'UniOver');
  assert.equal(appId, 'br.uniover.app');
  const strings = read(`${main}/res/values/strings.xml`);
  const valueOf = (name) => strings.match(new RegExp(`<string name="${name}">([^<]*)</string>`))?.[1];
  assert.equal(valueOf('app_name'), 'UniOver');
  assert.equal(valueOf('title_activity_main'), 'UniOver');
  assert.equal(valueOf('package_name'), 'br.uniover.app');
  // No text of the app says the old name; addresses and ids keep it.
  const texts = [...strings.matchAll(/<string name="(?!package_name|custom_url_scheme|asset_statements)[^>]*>([^<]*)</g)];
  assert.ok(texts.length > 2);
  for (const [, text] of texts) assert.doesNotMatch(text, /\buniover\b/);
});

test('webDir holds only the offline page', () => {
  const { webDir } = config();
  assert.equal(webDir, 'www');
  assert.deepEqual(readdirSync(join(root, webDir), { recursive: true }).sort(), [
    'offline.css',
    'offline.html',
    'offline.js',
  ]);
});

test('the offline page has no inline script or style', () => {
  const html = read('www/offline.html');
  assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=/);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/);
  assert.match(html, /Tentar de novo/);
});

test('the user agent carries the shell version', () => {
  const version = read('../../VERSION').trim();
  const { appendUserAgent } = config().android;
  assert.match(appendUserAgent, / UniOverApp\/\d+\.\d+\.\d+/);
  assert.equal(appendUserAgent, ` UniOverApp/${version}`);
});

test('the manifest asks for the network, the vibration, the TV timer and the rest only and refuses cleartext', () => {
  const manifest = read(`${main}/AndroidManifest.xml`);
  const permissions = [...manifest.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)];
  assert.deepEqual(
    permissions.map((match) => match[1].replace('android.permission.', '')),
    [
      'INTERNET',
      'ACCESS_LOCAL_NETWORK',
      'ACCESS_NETWORK_STATE',
      'CHANGE_NETWORK_STATE',
      'CHANGE_WIFI_MULTICAST_STATE',
      'VIBRATE',
      'SCHEDULE_EXACT_ALARM',
      'USE_EXACT_ALARM',
      'RECEIVE_BOOT_COMPLETED',
      'WAKE_LOCK',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_CONNECTED_DEVICE',
      'POST_NOTIFICATIONS',
    ],
  );
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
});

test('the app points at the statements of the site', () => {
  assert.match(
    read(`${main}/AndroidManifest.xml`),
    /android:name="asset_statements"\s+android:resource="@string\/asset_statements"/,
  );
  const text = read(`${main}/res/values/strings.xml`).match(/<string name="asset_statements"[^>]*>([^<]*)</)[1];
  assert.deepEqual(JSON.parse(text.replaceAll('\\"', '"')), [
    { include: `${origin().origin}/.well-known/assetlinks.json` },
  ]);
});

test('the App Links filter targets the site host', () => {
  const manifest = read(`${main}/AndroidManifest.xml`);
  const filter = manifest.match(/<intent-filter android:autoVerify="true">[\s\S]*?<\/intent-filter>/);
  assert.ok(filter, 'no autoVerify intent filter');
  assert.match(filter[0], /android:scheme="https"/);
  assert.match(filter[0], /android:host="\$\{siteHost\}"/);
  // The placeholder is filled by Gradle from the same app.config.json.
  const gradle = read('android/app/build.gradle');
  assert.match(gradle, /app\.config\.json/);
  assert.match(gradle, /siteHost:\s*new URI\(appConfig\.siteOrigin\)\.host/);
});

test('the browser of the phone gets the app file that the site serves', () => {
  const site = '../web/public';
  const { url } = JSON.parse(read(`${site}/instalar/app.json`)).android;
  const file = read(`${main}/java/br/uniover/app/MainActivity.java`).match(/APP_FILE = "([^"]+)"/)?.[1];
  assert.equal(file, url);
  assert.equal(JSON.parse(read(`${site}/app-shell.json`)).android.url, origin().origin + url);
});

test('versionCode grows with the version and with the build number', () => {
  const gradle = read('android/app/build.gradle');
  assert.match(gradle, /\.\.\/\.\.\/\.\.\/VERSION/);
  const ruleOf = (name) => {
    const rule = gradle.match(new RegExp(`def ${name} = (.+)`));
    assert.ok(rule, `no ${name} rule`);
    assert.match(rule[1], /^[\w\s[\]*+]+$/);
    return rule[1];
  };
  const repoRule = new Function('versionParts', `return ${ruleOf('repoVersionCode')}`);
  const codeRule = new Function('repoVersionCode', 'appBuildNumber', `return ${ruleOf('appVersionCode')}`);
  const code = (version, build) => codeRule(repoRule(version.split('.').map(Number)), build);

  const current = read('../../VERSION').trim();
  const androidLimit = 2_100_000_000;
  // Far more runs than the workflow will reach.
  for (const version of [current, '99.99.99']) {
    assert.ok(code(version, 99_999) < androidLimit, `${version} does not fit`);
  }
  assert.ok(code(current, 2) > code(current, 1));
  assert.ok(code('0.89.4', 41) > code('0.89.3', 40));
  // The first published preview used the version alone: 0.89.3 was 8903.
  assert.ok(code('0.89.3', 0) > 8903);

  assert.match(gradle, /findProperty\('appBuildNumber'\) \?: '0'/);
  assert.match(gradle, /versionCode appVersionCode/);
  assert.match(gradle, /versionName repoVersion/);
});

test('the app declares a webkit library with web authentication', () => {
  assert.match(read('android/app/build.gradle'), /implementation "androidx\.webkit:webkit:\$androidxWebkitVersion"/);
  const version = read('android/variables.gradle').match(/androidxWebkitVersion = '(\d+)\.(\d+)\./);
  assert.ok(version, 'no androidxWebkitVersion');
  // setWebAuthenticationSupport was added in 1.12.0.
  assert.ok(Number(version[1]) > 1 || Number(version[2]) >= 12);
});

test('release signing falls back to the debug key', () => {
  const gradle = read('android/app/build.gradle');
  for (const name of ['STORE_FILE', 'STORE_PASSWORD', 'KEY_ALIAS', 'KEY_PASSWORD']) {
    assert.match(gradle, new RegExp(`signingValue\\('UNIOVER_APP_${name}'\\)`));
  }
  assert.match(gradle, /signingConfigs\.debug/);
});

test('the three shortcuts point at the module paths', () => {
  const shortcuts = read(`${main}/res/xml/shortcuts.xml`);
  const targets = [...shortcuts.matchAll(/android:data="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(targets, ['/tv/', '/pc/', '/treino/'].map((path) => origin().origin + path));
  assert.match(read(`${main}/AndroidManifest.xml`), /android:resource="@xml\/shortcuts"/);
});

test('shortcut and link targets reach the WebView', () => {
  const activity = `${main}/java/br/uniover/app/MainActivity.java`;
  assert.ok(existsSync(join(root, activity)));
  assert.match(read(activity), /onNewIntent/);
});

test('the app serves every file the offline page links to', () => {
  const activity = read(`${main}/java/br/uniover/app/MainActivity.java`);
  const links = [...read('www/offline.html').matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(links.length, 3);
  for (const link of links) {
    assert.ok(activity.includes(`case "/${link}":`), `${link} is not served`);
  }
});

const shortcutIcons = () =>
  [...read(`${main}/res/xml/shortcuts.xml`).matchAll(/android:shortcutId="(\w+)"\s+android:icon="@([^"]+)"/g)].map(
    ([, id, icon]) => ({ id, icon }),
  );

test('each shortcut has its own icon, never the one of the app', () => {
  const icons = shortcutIcons();
  assert.deepEqual(
    icons.map(({ id }) => id),
    ['tv', 'pc', 'treino'],
  );
  assert.equal(new Set(icons.map(({ icon }) => icon)).size, icons.length);
  for (const { icon } of icons) {
    assert.doesNotMatch(icon, /ic_launcher/);
    const [type, name] = icon.split('/');
    assert.equal(type, 'mipmap');
    const file = `${main}/res/mipmap-anydpi-v26/${name}.xml`;
    assert.ok(existsSync(join(root, file)), `${file} is missing`);
    for (const layer of ['background', 'foreground', 'monochrome']) {
      assert.match(read(file), new RegExp(`<${layer} android:drawable="@(color|drawable)/\\w+"`));
    }
  }
});

test('each shortcut draws the icon that the home draws for its module', () => {
  const home = read('../web/src/app/modules/home/module-app-icon.ts').replaceAll('\r', '');
  const modules = { tv: 'tv', pc: 'desktop', treino: 'activity' };
  for (const [id, module] of Object.entries(modules)) {
    const block = home.match(new RegExp(`\\n  ${module}: \\{\\n([\\s\\S]*?)\\n  \\},`))?.[1];
    assert.ok(block, `the home has no ${module} icon`);
    const paths = [...block.matchAll(/\bd: '([^']+)'/g)].map((match) => match[1]);
    const vector = read(`${main}/res/drawable/ic_shortcut_${id}_foreground.xml`);
    assert.deepEqual(
      [...vector.matchAll(/android:pathData="([^"]+)"/g)].map((match) => match[1]),
      paths,
    );
  }
});
