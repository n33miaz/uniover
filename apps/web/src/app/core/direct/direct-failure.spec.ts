import { HttpErrorResponse } from '@angular/common/http';
import { ApiProblem, networkProblem } from '../auth/api-problem';
import { directOpenCauseOf, failureFor, isDirectRevoked, offerRefusalOf } from './direct-failure';

const answered = (status: number, kind?: string) =>
  new HttpErrorResponse({
    status,
    error: kind ? { type: `https://uniover.dev/problems/${kind}` } : null,
  });

describe('direct channel failure classification', () => {
  it.each<[string, unknown]>([
    ['another status', answered(403, 'pc-direct-revoked')],
    ['another type', answered(409, 'pc-direct-busy')],
    ['no body', answered(409)],
    ['a type that is not text', new HttpErrorResponse({ status: 409, error: { type: 7 } })],
    ['not an HTTP error', new Error('pc-direct-revoked')],
  ])('does not read %s as a revoked access', (_, error) => {
    expect(isDirectRevoked(error)).toBe(false);
  });

  it.each([
    ['pc-device-pending', 'device-pending'],
    ['pc-device-unknown', 'device-unknown'],
  ])('reads the %s refusal', (kind, refusal) => {
    expect(offerRefusalOf(answered(403, kind))).toBe(refusal);
  });

  it.each<[string, unknown]>([
    ['a 403 of another type', answered(403, 'forbidden')],
    ['a 403 without a type', answered(403)],
    ['a refusal type on another status', answered(409, 'pc-device-pending')],
    ['an error that is not from HTTP', new Error('pc-device-pending')],
  ])('names no refusal for %s', (_, error) => {
    expect(offerRefusalOf(error)).toBeNull();
  });

  it.each<[number, string]>([
    [400, 'offer-failed'],
    [403, 'offer-failed'],
    [409, 'offer-failed'],
    [499, 'offer-failed'],
    [500, 'offer-unavailable'],
  ])('classifies an offer answered with %i as %s', (status, cause) => {
    expect(directOpenCauseOf(answered(status), 'offer')).toBe(cause);
  });

  it('classifies an offer error already read as an API problem', () => {
    expect(directOpenCauseOf(networkProblem(), 'offer')).toBe('offer-network');
    expect(directOpenCauseOf(new ApiProblem(403, 'pc-device-denied', 'no'), 'offer')).toBe(
      'device-denied',
    );
  });

  it('keeps the stage as the cause of a failure to send the token, whatever the error', () => {
    expect(directOpenCauseOf(answered(503), 'auth-send')).toBe('auth-send');
  });

  it.each([undefined, 'stale_layout'])('hands the agent code %s to the screen as a 502', (code) => {
    const error = failureFor(code);
    expect(error.status).toBe(502);
    expect(error.error).toEqual({ agentError: code ?? 'failed' });
  });

  it('reads an agent that is not ready as an uncertain result', () => {
    expect(failureFor('not_ready').status).toBe(504);
  });
});
