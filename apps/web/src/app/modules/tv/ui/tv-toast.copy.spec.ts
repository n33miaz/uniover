import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import { FAILURE_HELP } from '../../../shared/ui/help-sheet/failure-help';
import { describeFailure, type TvFailureContext } from '../data/tv-errors';
import { powerOffNotice } from '../data/tv-power';

/** Palavras que contam o que foi enviado à TV ou expõem a técnica: nenhum aviso as usa. */
const TECHNICAL =
  /comando|enviad|endere[cç]o|adb|c[oó]digo|pedido|requisi|servi[cç]o|conex[aã]o com a tv/i;
/** Um aviso é lido de relance: até duas frases curtas. */
const MAX_LENGTH = 70;

function problem(status: number, extra: Record<string, unknown> = {}): HttpErrorResponse {
  return new HttpErrorResponse({
    status,
    headers: new HttpHeaders(),
    error: { status, ...extra },
  });
}

const CASES: readonly (readonly [string, HttpErrorResponse, TvFailureContext?])[] = [
  ['400', problem(400)],
  ['401', problem(401)],
  ['403', problem(403)],
  ['404', problem(404)],
  ['409 settings', problem(409, { type: 'https://uniover.app/problems/settings-unsupported' })],
  ['409 cleanup', problem(409, { type: 'https://uniover.app/problems/cleanup-in-progress' })],
  ['409 schedule', problem(409, { type: 'https://uniover.app/problems/power-schedule-changed' })],
  ['409 shortcut', problem(409, { type: 'https://uniover.app/problems/shortcut-disabled' })],
  ['409 inputs', problem(409, { type: 'https://uniover.app/problems/inputs-unsupported' })],
  ['409 unknown', problem(409, { type: 'https://uniover.app/problems/a-kind-of-the-future' })],
  ['429', problem(429)],
  ['502 generic', problem(502)],
  ['502 PC starting', problem(502, { agentError: 'agent_starting' })],
  ['502 unreachable', problem(502, { agentError: 'TV_UNREACHABLE' })],
  ['502 adb unreachable', problem(502, { agentError: 'adb_unreachable' })],
  ['502 idle', problem(502, { agentError: 'adb_idle' })],
  ['502 unauthorized', problem(502, { agentError: 'adb_unauthorized' })],
  ['502 identity', problem(502, { agentError: 'adb_identity' })],
  ['502 report missing', problem(502, { agentError: 'cleanup_report_missing' })],
  ['502 device changed', problem(502, { agentError: 'adb_device_changed' })],
  ['502 unsafe', problem(502, { agentError: 'power_off_unsafe' }), 'power-off'],
  ['502 uncertain', problem(502, { agentError: 'uncertain' }), 'power-off'],
  ['502 offline', problem(502, { agentError: 'offline' }), 'power-off'],
  ['502 failed', problem(502, { agentError: 'failed' }), 'power-off'],
  ['503 stalled', problem(503, { stalled: true, reconnecting: true })],
  ['503 reconnecting', problem(503, { reconnecting: true })],
  ['503 offline', problem(503, { type: 'https://uniover.app/problems/agent-offline' })],
  ['504', problem(504)],
  ['504 cleanup', problem(504), 'cleanup'],
  ['504 power-off', problem(504), 'power-off'],
  ['network', new HttpErrorResponse({ status: 0 })],
];

describe('texto dos avisos da TV', () => {
  for (const [label, error, context] of CASES) {
    it(`falha ${label}: curta e sem termo técnico`, () => {
      const { message } = describeFailure(error, context);
      expect(message).not.toMatch(TECHNICAL);
      expect(message.length).toBeLessThanOrEqual(MAX_LENGTH);
    });
  }

  it('desligar: nenhum resultado conta o que foi enviado', () => {
    for (const outcome of ['off', 'already_off', 'sent'] as const) {
      const text = powerOffNotice(outcome);
      expect(text).not.toMatch(TECHNICAL);
      expect(text.length).toBeLessThanOrEqual(MAX_LENGTH);
    }
  });

  it('folha de ajuda: nenhuma causa usa termo técnico', () => {
    for (const help of Object.values(FAILURE_HELP)) {
      expect(`${help.title} ${help.message} ${help.fix}`).not.toMatch(TECHNICAL);
    }
  });
});
