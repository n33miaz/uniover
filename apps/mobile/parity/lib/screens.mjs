/**
 * The signed-in screens. `shows` is what has to be visible for the screen to count as open: two equal sign-in pages, or
 * two equal waits, would otherwise pass as equal. `open` is what a person does after the page loads, and `gone` is what
 * the screen shows only for a few seconds.
 */

const ready = (screen) => `[data-screen-ready="${screen}"]`;

/** Shown while the training data arrives and for 3 s after it. */
const SYNC_RING = 'app-training-sync-ring button';

/** Shown for 3.5 s after a video is saved: longer than the time between two readings. */
const SAVED_NOTICE = '.ui-notice[role=status]';

async function feedTv(page, { samples, timeoutMs }) {
  await samples.sendTvState(page, timeoutMs);
}

/** Starts the workout of the day, without a weekly program, and opens its first exercise. */
async function startWorkout(page) {
  await page.getByRole('button', { name: 'Iniciar Treino' }).click();
  const skip = page.getByRole('button', { name: 'Seguir sem Programa' });
  const suggested = page.locator('app-workout-day .exercise.suggested');
  await skip.or(suggested).first().waitFor();
  if (await skip.isVisible()) await skip.click();
  await suggested.click();
}

async function saveVideo(page) {
  await page.getByLabel('Link do vídeo').fill('https://youtu.be/video123');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
}

export const SCREENS = {
  home: { path: '/', shows: 'app-home-page' },
  tv: { path: '/tv/', shows: '.shortcut:not(.add)', open: feedTv },
  'tv-apps': { path: '/tv/?painel=apps', shows: 'app-tv-apps-modal', open: feedTv },
  'training-today': { path: '/treino/', shows: 'app-training-page .week', gone: SYNC_RING },
  'training-progress': {
    path: '/treino/progresso',
    shows: 'app-progress-line-chart canvas',
    gone: SYNC_RING,
  },
  'training-session': {
    path: '/treino/',
    shows: 'app-live-session button.go',
    open: startWorkout,
    gone: SYNC_RING,
  },
  'shopping-list': { path: '/compras/lista', shows: 'li.item' },
  'shopping-market': { path: '/compras/mercado', shows: '.totals' },
  videos: { path: '/videos', shows: '.item-card', open: saveVideo, gone: SAVED_NOTICE },
  pc: { path: '/pc/', shows: ready('pc') },
  vacuum: { path: '/aspirador', shows: 'app-vacuum-ring' },
  settings: { path: '/ajustes', shows: ready('settings') },
  'settings-profile': { path: '/ajustes/perfil', shows: 'app-profile-page' },
  'settings-appearance': { path: '/ajustes/aparencia', shows: 'app-appearance-page' },
  'settings-security': { path: '/ajustes/seguranca', shows: 'app-security-page' },
  'settings-devices': { path: '/ajustes/dispositivos', shows: 'app-devices-page' },
};
