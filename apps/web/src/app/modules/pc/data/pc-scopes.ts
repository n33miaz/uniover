import { PC_FILES_CAPABILITY, PC_LID_CAPABILITY, PC_POWER_SCHEDULE_CAPABILITY } from './pc-types';

/** What the owner of a computer lets another person do with it. `control` (mouse, keyboard and media) is always there. */
export type PcScope = 'control' | 'screen' | 'power';

const SCOPES: readonly PcScope[] = ['control', 'screen', 'power'];

/** Only the scopes this app knows, with `control` first. */
export function readScopes(raw: unknown): readonly PcScope[] {
  const given: readonly unknown[] = Array.isArray(raw) ? raw : [];
  return SCOPES.filter((scope) => scope === 'control' || given.includes(scope));
}

/**
 * What stays with the owner of the computer whatever was shared: files, reading the clipboard and the settings of Windows.
 * Sending a text to the clipboard goes with the control, as typing it does.
 */
const OWNER_ONLY: readonly string[] = [
  PC_FILES_CAPABILITY,
  'pc.clipboard.read.v1',
  PC_LID_CAPABILITY,
];

const BY_SCOPE: Readonly<Record<string, PcScope>> = {
  'pc.screen.v1': 'screen',
  [PC_POWER_SCHEDULE_CAPABILITY]: 'power',
};

/** What of a computer is left for somebody it was shared with. */
export function sharedCapabilities(
  capabilities: readonly string[],
  scopes: readonly PcScope[],
): readonly string[] {
  return capabilities.filter((name) => {
    const scope = BY_SCOPE[name];
    return !OWNER_ONLY.includes(name) && (scope === undefined || scopes.includes(scope));
  });
}
