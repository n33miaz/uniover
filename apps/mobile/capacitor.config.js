const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { siteOrigin } = require('./app.config.json');

// The shell reports the same version as the APK: the repository VERSION file.
const version = readFileSync(join(__dirname, '../../VERSION'), 'utf8').trim();

module.exports = {
  appId: 'br.uniover.app',
  appName: 'UniOver',
  webDir: 'www',
  server: {
    url: siteOrigin,
    errorPath: 'offline.html',
    androidScheme: 'https',
    // The site's own service worker handles its requests, as in the browser.
    resolveServiceWorkerRequests: false,
  },
  android: {
    appendUserAgent: ` UniOverApp/${version}`,
  },
};
