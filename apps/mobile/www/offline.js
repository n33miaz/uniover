// window.SITE_ORIGIN and window.SITE_PAGE (the page that did not open) are provided by the app (offline-config.js).
const RETRY_MS = 5000;
const statusLine = document.getElementById('status');

function openSite() {
  window.location.replace(window.SITE_PAGE);
}

function probeSite() {
  // An image only loads when the site really answers: a host still waking up sends an error or a holding page.
  // This needs no CORS permission from the site.
  const probe = new Image();
  probe.onload = openSite;
  probe.onerror = () => {
    statusLine.textContent = 'Ainda sem resposta. Tentando de novo automaticamente.';
  };
  probe.src = `${window.SITE_ORIGIN}/icons/icon-192.png?probe=${Date.now()}`;
}

// Straight to the page, with no probe: the service worker of the site may answer it without network, and it never sees
// a request made from here.
document.getElementById('retry').addEventListener('click', openSite);
// The first try waits one interval, so a failing start page cannot bounce in a tight loop.
window.setInterval(probeSite, RETRY_MS);
