// The sample answers of the web end-to-end tests, read here and never copied. `loadSamples` in signed-in.mjs bundles this.
export { mockIdentityApi } from '../../../web/e2e/auth/identity-mock';
export { seedSettings } from '../../../web/e2e/catalog/catalog-seed';
export { mockClimateApi } from '../../../web/e2e/climate-mock';
export { mockDevicesApi } from '../../../web/e2e/devices/devices-mock';
export { mockPcApi } from '../../../web/e2e/pc/pc-mock';
export { mockAuditApi } from '../../../web/e2e/settings/audit-mock';
export { mockSiriApi } from '../../../web/e2e/settings/siri-mock';
export { mockShoppingApi } from '../../../web/e2e/shopping/shopping-mock';
export { mockSystemApi } from '../../../web/e2e/system/system-mock';
export { seedProgress } from '../../../web/e2e/training/progress-seed';
export { seedTraining } from '../../../web/e2e/training/support/training-seed';
export { mockTrainingApi } from '../../../web/e2e/training/support/training-server';
export { mockLivreApi } from '../../../web/e2e/tv/livre-mock';
export {
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from '../../../web/e2e/tv/tv-mock';
export { ROOM, robotControls } from '../../../web/e2e/vacuum-mock';
