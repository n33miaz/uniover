import { jpegFrame, flush, MONITOR, setup } from './screen-page-test-kit';
import { vi } from 'vitest';

/** Warm (as the module shell hosts it), opened and showing the first frame. */
export async function warmLive(options: Parameters<typeof setup>[0] = {}) {
  const harness = setup(options);
  harness.fixture.componentRef.setInput('warm', true);
  harness.fixture.detectChanges();
  await flush();
  harness.peer.channel.receive(JSON.stringify(MONITOR));
  harness.peer.channel.receive(jpegFrame(1));
  await flush();
  harness.fixture.detectChanges();
  const canvas = () => harness.root.querySelector('canvas')!;
  const badge = () => harness.root.querySelector('.reconnecting');
  return { ...harness, canvas, badge };
}

export type WarmHarness = Awaited<ReturnType<typeof warmLive>>;

/** The PC answers every request until the renewal is due. */
export async function untilRenewal(harness: WarmHarness) {
  for (let second = 2; second < 77; second++) {
    vi.advanceTimersByTime(1_000);
    harness.peer.channel.receive(jpegFrame(second));
    await flush();
  }
  await flush(60);
  harness.fixture.detectChanges();
}

/** Hides or shows the page. */
export function turn(harness: WarmHarness, state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
  harness.fixture.detectChanges();
}
