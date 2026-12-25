import { HttpErrorResponse } from '@angular/common/http';
import {
  ScreenFailureCause,
  directOpenDetail,
  offerFailureCause,
  refusedScreenFailure,
  retryableScreenFailure,
  screenFailureCode,
} from './screen-failure';

const BROWSER = 'O navegador não conseguiu preparar a conexão.';
const GENERIC = 'O pedido para abrir a tela não foi concluído.';

/** Typed by the whole union, so a new cause does not compile until it says here whether it is asked again by itself. */
const CAUSES: Readonly<Record<ScreenFailureCause, boolean>> = {
  forbidden: false,
  'device-pending': false,
  'device-denied': false,
  'device-unknown': false,
  'offer-network': true,
  'offer-session': true,
  'offer-forbidden': false,
  'offer-unavailable': true,
  'offer-offline': true,
  'offer-reconnecting': true,
  'offer-timeout': true,
  'offer-rate-limited': true,
  'offer-failed': true,
  'offer-locked': true,
  'offer-elevated': true,
  'offer-not-in-front': true,
  'offer-device-pending': true,
  'offer-device-denied': true,
  'offer-device-unknown': true,
  'offer-not-found': true,
  'offer-invalid': true,
  'offer-key-unsupported': true,
  'offer-countdown-gone': true,
  'offer-cancelled': true,
  'offer-unknown': true,
  'access-lost': false,
  setup: true,
  'local-offer': true,
  'scope-missing': true,
  'remote-answer': true,
  'auth-send': true,
  'request-send': true,
  'open-timeout': true,
  'clock-timeout': true,
  'start-timeout': true,
  'frame-timeout': true,
  'channel-closed': true,
  'channel-error': true,
  'connection-failed': true,
  'invalid-message': true,
  'frame-paint': true,
  'direct-lost': true,
};

const EVERY_CAUSE = Object.entries(CAUSES) as [ScreenFailureCause, boolean][];

/** Values outside the closed union, as an older or newer build could hand them over. */
const UNKNOWN_CODES = ['', 'offer-', 'something-new', 'Frame-Timeout', 'toString'].map(
  (code) => code as ScreenFailureCause,
);

const refused = (status: number, body: unknown = null) =>
  new HttpErrorResponse({ status, error: body });

const problem = (status: number, kind: string) =>
  refused(status, { type: `https://uniover.dev/problems/${kind}` });

describe('screen-failure', () => {
  describe('retryableScreenFailure', () => {
    it.each(EVERY_CAUSE)('answers for %s: %s', (cause, retryable) => {
      expect(retryableScreenFailure(cause)).toBe(retryable);
    });

    it.each(UNKNOWN_CODES)('retries the unknown code "%s"', (cause) => {
      expect(retryableScreenFailure(cause)).toBe(true);
    });
  });

  it.each(EVERY_CAUSE)('leaves %s to the person only when it is a refusal', (cause) => {
    const refused = ['forbidden', 'offer-forbidden', 'device-denied'].includes(cause);
    expect(refusedScreenFailure(cause)).toBe(refused);
  });

  describe('screenFailureCode', () => {
    it.each(EVERY_CAUSE)('prefixes %s', (cause) => {
      expect(screenFailureCode(cause)).toBe(`screen.${cause}`);
    });

    it('keeps an empty or unknown cause as it came', () => {
      expect(screenFailureCode('' as ScreenFailureCause)).toBe('screen.');
      expect(screenFailureCode('something-new' as ScreenFailureCause)).toBe('screen.something-new');
    });
  });

  describe('directOpenDetail', () => {
    type Cause = Parameters<typeof directOpenDetail>[0];

    it.each<[Cause, string]>([
      ['start-timeout', 'O PC não confirmou o canal direto a tempo.'],
      ['offer-session', 'O servidor não reconheceu a sessão deste aparelho.'],
      ['offer-unavailable', 'O servidor está indisponível no momento.'],
      ['offer-failed', 'O pedido para abrir o canal direto não foi concluído.'],
      ['access-lost', 'O acesso ao canal direto deste PC deixou de valer.'],
    ])('has its own text for %s', (cause, detail) => {
      expect(directOpenDetail(cause)).toBe(detail);
    });

    it.each<[Cause, string]>([
      ['offer-network', 'Sem conexão com o servidor.'],
      ['setup', BROWSER],
      ['local-offer', BROWSER],
      ['remote-answer', 'O navegador não aceitou a resposta do PC.'],
      ['auth-send', 'O pedido não pôde ser enviado ao PC.'],
      ['connection-failed', 'A conexão com o PC caiu.'],
      ['open-timeout', 'O canal direto com o PC não abriu a tempo.'],
      ['clock-timeout', 'O PC não respondeu ao teste do canal direto.'],
    ])('explains %s', (cause, detail) => {
      expect(directOpenDetail(cause)).toBe(detail);
    });

    it('falls back to the generic text for an unknown code', () => {
      expect(directOpenDetail('something-new' as Cause)).toBe(GENERIC);
    });
  });

  describe('offerFailureCause', () => {
    it.each([
      ['pc-direct-forbidden', 'forbidden'],
      ['pc-device-pending', 'device-pending'],
      ['pc-device-denied', 'device-denied'],
      ['pc-device-unknown', 'device-unknown'],
    ])('names the refusal behind a 403 %s', (kind, cause) => {
      expect(offerFailureCause(problem(403, kind))).toBe(cause);
    });

    it.each<[string, HttpErrorResponse, ScreenFailureCause]>([
      ['no answer', refused(0), 'offer-network'],
      ['a proxy 502 page', refused(502, '<html>'), 'offer-network'],
      ['a proxy 503 page', refused(503, '<html>'), 'offer-network'],
      ['401', refused(401), 'offer-session'],
      ['403 forbidden', problem(403, 'forbidden'), 'offer-forbidden'],
      ['429', refused(429), 'offer-rate-limited'],
      ['400', refused(400), 'offer-invalid'],
      ['404', refused(404), 'offer-not-found'],
      ['409', refused(409), 'offer-unavailable'],
      ['503 reconnecting', problem(503, 'agent-reconnecting'), 'offer-reconnecting'],
      ['503', refused(503), 'offer-offline'],
      ['504', refused(504), 'offer-timeout'],
      ['500', refused(500), 'offer-failed'],
    ])('names the request failure for %s', (_label, error, cause) => {
      expect(offerFailureCause(error)).toBe(cause);
    });

    it('does not read a device refusal out of a status other than 403', () => {
      expect(offerFailureCause(problem(409, 'pc-device-pending'))).toBe('offer-unavailable');
    });

    it.each([undefined, null, '', 'boom', 0, {}, new Error('boom')])(
      'reports %o, which is not an API answer, as unknown',
      (error) => {
        expect(offerFailureCause(error)).toBe('offer-unknown');
      },
    );
  });
});
