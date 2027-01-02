/** This phone lets a page read what was copied on it (a browser, or the app with its own bridge). */
export const canReadPhoneText = (): boolean => typeof navigator.clipboard?.readText === 'function';

/**
 * What was copied on this phone, or `null` when the phone refused. The browser and the app only allow it inside a tap, and the
 * app once per tap: call it before awaiting anything else.
 */
export async function readPhoneText(): Promise<string | null> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}
