import { readScopes, sharedCapabilities } from './pc-scopes';
import { PC_FILES_CAPABILITY, PC_LID_CAPABILITY, PC_POWER_SCHEDULE_CAPABILITY } from './pc-types';

describe('readScopes', () => {
  it.each([undefined, null, 'screen', { screen: true }, []])(
    'leaves only the control when the server gives %j',
    (raw) => {
      expect(readScopes(raw)).toEqual(['control']);
    },
  );

  it('keeps one of each known scope, in the same order whatever came', () => {
    expect(readScopes(['power', 'files', 'screen', 'power', 7, null])).toEqual([
      'control',
      'screen',
      'power',
    ]);
  });
});

describe('sharedCapabilities', () => {
  const unrestricted = ['pc.key.v2', 'pc.clipboard.v1'];
  const ownerOnly = [PC_FILES_CAPABILITY, 'pc.clipboard.read.v1', PC_LID_CAPABILITY];
  const all = [...ownerOnly, 'pc.screen.v1', PC_POWER_SCHEDULE_CAPABILITY, ...unrestricted];

  it('never gives what stays with the owner, even with every scope', () => {
    expect(sharedCapabilities(all, ['control', 'screen', 'power'])).toEqual([
      'pc.screen.v1',
      PC_POWER_SCHEDULE_CAPABILITY,
      ...unrestricted,
    ]);
  });

  it.each([
    ['screen', 'pc.screen.v1'],
    ['power', PC_POWER_SCHEDULE_CAPABILITY],
  ] as const)('opens with the %s scope only what belongs to it', (scope, capability) => {
    expect(sharedCapabilities(all, ['control', scope])).toEqual([capability, ...unrestricted]);
  });

  it('gives nothing the computer does not have', () => {
    expect(sharedCapabilities([], ['control', 'screen', 'power'])).toEqual([]);
  });
});
