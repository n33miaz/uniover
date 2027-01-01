import { deviceLabel, readSessionEnds, reasonLabel } from './session-ends';

const PERIOD = {
  days: 7,
  total: 4,
  reasons: [
    {
      reason: 'no-proof',
      count: 4,
      top: { browser: 'safari', platform: 'iphone', installed: 'yes', count: 3 },
    },
  ],
  noCookie: 50,
  signOuts: 2,
  repeated: 1,
};

describe('session ends', () => {
  it('keeps the periods, the ranking in the order of the server and what stays out of it', () => {
    expect(readSessionEnds({ retentionDays: 90, windows: [PERIOD] })).toEqual({
      retentionDays: 90,
      windows: [PERIOD],
    });
  });

  it('refuses an answer without periods, and a reason without its name or device', () => {
    expect(() => readSessionEnds(null)).toThrow();
    expect(() => readSessionEnds({ retentionDays: 90, windows: [] })).toThrow();
    const read = readSessionEnds({
      windows: [{ ...PERIOD, reasons: [null, { count: 2 }, { reason: 'expired', count: 1 }] }],
    });
    expect(read.windows[0].reasons).toEqual([]);
  });

  it('names every reason the server ranks, and shows a new one by its code', () => {
    const known = [
      'session-revoked',
      'guest-revoked',
      'guest-paused',
      'password-changed',
      'password-reset',
      'account-unavailable',
      'expired',
      'absolute-limit',
      'no-proof',
      'no-key',
      'window',
      'successor-used',
      'chained',
      'bad-signature',
      'challenge-invalid',
      'challenge-replayed',
      'unknown-token',
    ];
    const labels = known.map(reasonLabel);
    expect(new Set(labels).size).toBe(known.length);
    expect(labels.filter((label) => label.startsWith('Outro motivo'))).toEqual([]);
    expect(reasonLabel('algo-novo')).toBe('Outro motivo (algo-novo)');
  });

  it('describes the device, leaving out what the app did not say', () => {
    const device = { browser: 'safari', platform: 'iphone', installed: 'yes', count: 1 };
    expect(deviceLabel(device)).toBe('iPhone · Safari · app instalado');
    expect(deviceLabel({ ...device, platform: 'pc', browser: 'edge', installed: 'no' })).toBe(
      'Computador · Edge · no navegador',
    );
    expect(
      deviceLabel({ browser: 'unknown', platform: 'unknown', installed: 'unknown', count: 1 }),
    ).toBe('Aparelho não identificado');
  });
});
