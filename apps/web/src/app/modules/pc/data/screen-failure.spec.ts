import { HttpErrorResponse } from '@angular/common/http';
import {
  ScreenFailureCause,
  directOpenDetail,
  offerFailureCause,
  retryableScreenFailure,
  screenFailureCode,
  screenFailureDetail,
} from './screen-failure';

const BROWSER = 'O navegador não conseguiu preparar a conexão.';
const SEND = 'O pedido não pôde ser enviado ao PC.';
const CONNECTION = 'A conexão com o PC caiu.';
const GENERIC = 'O pedido para abrir a tela não foi concluído.';

/** Typed by the whole union, so a new cause does not compile until it has an expectation here. */
const CAUSES: Readonly<Record<ScreenFailureCause, readonly [retryable: boolean, detail: string]>> =
  {
    forbidden: [false, GENERIC],
    'device-pending': [false, GENERIC],
    'device-denied': [false, GENERIC],
    'device-unknown': [false, GENERIC],
    'offer-network': [true, 'Sem conexão com o servidor.'],
    'offer-session': [false, GENERIC],
    'offer-forbidden': [false, GENERIC],
    'offer-unavailable': [true, GENERIC],
    'offer-offline': [true, GENERIC],
    'offer-reconnecting': [true, GENERIC],
    'offer-timeout': [true, GENERIC],
    'offer-rate-limited': [true, GENERIC],
    'offer-failed': [true, GENERIC],
    'offer-locked': [false, GENERIC],
    'offer-elevated': [false, GENERIC],
    'offer-not-in-front': [false, GENERIC],
    'offer-device-pending': [false, GENERIC],
    'offer-device-denied': [false, GENERIC],
    'offer-device-unknown': [false, GENERIC],
    'offer-not-found': [false, GENERIC],
    'offer-invalid': [false, GENERIC],
    'offer-key-unsupported': [false, GENERIC],
    'offer-countdown-gone': [false, GENERIC],
    'offer-cancelled': [false, GENERIC],
    'offer-unknown': [true, GENERIC],
    'access-lost': [false, 'A visualização da tela deixou de estar disponível.'],
    setup: [false, BROWSER],
    'local-offer': [true, BROWSER],
    'scope-missing': [false, 'O servidor não incluiu a tela nesta sessão.'],
    'remote-answer': [true, 'O navegador não aceitou a resposta do PC.'],
    'auth-send': [true, SEND],
    'request-send': [true, SEND],
    'open-timeout': [false, 'O canal direto com o PC não abriu a tempo.'],
    'clock-timeout': [false, 'O PC não respondeu ao teste do canal direto.'],
    'start-timeout': [true, 'O PC não começou a enviar a imagem a tempo.'],
    'frame-timeout': [true, 'O PC parou de responder.'],
    'channel-closed': [true, CONNECTION],
    'channel-error': [true, CONNECTION],
    'connection-failed': [true, CONNECTION],
    'invalid-message': [true, 'O PC enviou dados que o app não entendeu.'],
    'frame-paint': [true, 'A imagem recebida não pôde ser desenhada.'],
    'direct-lost': [true, 'O canal direto com o PC caiu.'],
  };

const EVERY_CAUSE = Object.entries(CAUSES).map(
  ([cause, [retryable, detail]]) => [cause as ScreenFailureCause, retryable, detail] as const,
);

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

    it.each(UNKNOWN_CODES)('does not retry the unknown code "%s"', (cause) => {
      expect(retryableScreenFailure(cause)).toBe(false);
    });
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

  describe('screenFailureDetail', () => {
    it.each(EVERY_CAUSE)('explains %s', (cause, _retryable, detail) => {
      expect(screenFailureDetail(cause)).toBe(detail);
    });

    it.each(UNKNOWN_CODES)('falls back to the generic text for "%s"', (cause) => {
      expect(screenFailureDetail(cause)).toBe(GENERIC);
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

    it.each<Cause>([
      'offer-network',
      'setup',
      'local-offer',
      'remote-answer',
      'auth-send',
      'connection-failed',
      'open-timeout',
      'clock-timeout',
    ])('shares the screen text for %s', (cause) => {
      expect(directOpenDetail(cause)).toBe(CAUSES[cause][1]);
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
