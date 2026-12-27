import { QrLoginStarted } from '../auth-api';
import {
  canStillScan,
  remainingPercent,
  remainingSeconds,
  shownQr,
} from './qr-login-panel.shown-qr';

describe('the QR shown by the login panel', () => {
  const now = Date.parse('2026-10-24T12:00:00Z');
  const config = { renewLeadMs: 2_000, fallbackLifetimeMs: 20_000 };
  const started = (over: Partial<QrLoginStarted> = {}): QrLoginStarted => ({
    code: 'AbC+123',
    pollSecret: 'segredo',
    expiresAt: '2026-10-24T12:00:30Z',
    expiresIn: 10,
    ...over,
  });
  const show = (over?: Partial<QrLoginStarted>) =>
    shownQr(started(over), 'https://uniover.exemplo.app', config);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  it('carries the encoded code in the link and never the polling secret', () => {
    const qr = show();

    expect(qr.code).toBe('AbC+123');
    expect(qr.secret).toBe('segredo');
    expect(qr.link).toBe('https://uniover.exemplo.app/entrar/qr?codigo=AbC%2B123');
  });

  it('is renewed a little before it expires', () => {
    expect(show()).toMatchObject({
      shownAt: now,
      renewAt: now + 8_000,
      expiresAt: now + 10_000,
    });
  });

  it('never gives more than a quarter of a short lifetime to the renewal margin', () => {
    expect(show({ expiresIn: 4 })).toMatchObject({ renewAt: now + 3_000, expiresAt: now + 4_000 });
  });

  it('falls back to the expiry time and then to the configured lifetime', () => {
    expect(show({ expiresIn: 0 }).expiresAt).toBe(now + 30_000);
    expect(show({ expiresIn: 0, expiresAt: '2026-10-24T11:59:00Z' }).expiresAt).toBe(now + 20_000);
    expect(show({ expiresIn: 0, expiresAt: 'ilegível' }).expiresAt).toBe(now + 20_000);
  });

  it('can be scanned until it really expires, even after the renewal time', () => {
    const qr = show();

    vi.setSystemTime(qr.renewAt);
    expect(canStillScan(qr)).toBe(true);
    vi.setSystemTime(qr.expiresAt);
    expect(canStillScan(qr)).toBe(false);
    expect(canStillScan(null)).toBe(false);
  });

  it('counts down to the renewal, from 100 to 0, without leaving that range', () => {
    const qr = show();

    expect(remainingPercent(qr, now - 1_000)).toBe(100);
    expect(remainingPercent(qr, now)).toBe(100);
    expect(remainingPercent(qr, now + 2_000)).toBe(75);
    expect(remainingPercent(qr, now + 9_000)).toBe(0);
    expect(remainingPercent({ ...qr, renewAt: qr.shownAt }, now)).toBe(0);
    expect(remainingPercent(null, now)).toBe(0);
  });

  it('rounds the seconds left up and stops at zero', () => {
    const qr = show();

    expect(remainingSeconds(qr, now + 500)).toBe(8);
    expect(remainingSeconds(qr, now + 9_000)).toBe(0);
    expect(remainingSeconds(null, now)).toBe(0);
  });
});
