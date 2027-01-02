import { BrowserContext, Page } from '@playwright/test';
import { seedBenchHistory } from './today-seed';
import { DeviceStubs, installClock, stubDevice } from './today-pages';
import { startTraining } from './training-pages';

/** Relógio controlado, aparelhos falsos e o servidor de teste já com o histórico do supino. */
export async function launch(
  context: BrowserContext,
  page: Page,
  options: { history?: boolean; stubs?: DeviceStubs } = {},
) {
  await installClock(page);
  await stubDevice(page, options.stubs ?? {});
  const server = await startTraining(context, page);
  if (options.history !== false) seedBenchHistory(server);
  return server;
}

/** O relógio do descanso ("1:45"). */
export const restTime = (page: Page) => page.locator('.rest .time');
