// window.SITE_ORIGIN is provided by the app (offline-config.js).
const RETRY_MS = 5000;
const statusLine = document.getElementById('status');

function attempt() {
  // An image only loads when the site really answers: a host still waking up sends an error or a holding page.
  // This needs no CORS permission from the site.
  const probe = new Image();
  probe.onload = () => window.location.replace(`${window.SITE_ORIGIN}/`);
  probe.onerror = () => {
    statusLine.textContent = 'Ainda sem resposta. Tentando de novo automaticamente.';
  };
  probe.src = `${window.SITE_ORIGIN}/icons/icon-192.png?probe=${Date.now()}`;
}

document.getElementById('retry').addEventListener('click', () => {
  statusLine.textContent = 'Tentando agora...';
  attempt();
});
// The first try waits one interval, so a failing start page cannot bounce in a tight loop.
window.setInterval(attempt, RETRY_MS);
