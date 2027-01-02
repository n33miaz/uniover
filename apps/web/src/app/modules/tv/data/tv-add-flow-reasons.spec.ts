import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PhonePairing } from './transport/phone-pairing';
import { type AddFoundTv, PHONE_PC } from './tv-add-api';
import { type AddFlowHarness, SAMSUNG, mountAddFlow, settle } from './tv-add-flow-test-kit';

const MINE: AddFoundTv = { ...SAMSUNG, id: 'phone-1', controlled: false };
const PHONE = { slug: PHONE_PC, name: 'Este celular', online: true };
const PC = { slug: 'pc-casa', name: 'PC', online: true };

describe('TvAddFlowState tells why a TV did not accept', () => {
  const pairing = {
    start: vi.fn(),
    answer: vi.fn(),
    cancel: vi.fn(),
    follow: () => () => undefined,
  };
  const record = vi.fn();
  let kit: AddFlowHarness;

  const mount = async (pcs: object[], near: AddFoundTv[] = [MINE]) => {
    record.mockReset();
    pairing.cancel.mockReset();
    pairing.start.mockReset().mockResolvedValue('allow');
    pairing.answer.mockReset().mockResolvedValue({ tv: null, error: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: PhonePairing, useValue: pairing },
        { provide: ClientTelemetry, useValue: { record } },
      ],
    });
    kit = await mountAddFlow([SAMSUNG]);
    kit.api.scan.mockImplementation(async (slug: string) => ({
      status: 'ok',
      items: slug === PHONE_PC ? near : [SAMSUNG],
    }));
    kit.api.pcs.mockResolvedValue(pcs);
    await kit.flow.loadPcs();
  };

  const onPhone = async () => {
    await mount([PHONE]);
    await kit.flow.scan();
    await kit.flow.choose(MINE);
  };

  const onPc = async () => {
    kit.flow.pc.set(kit.flow.pcs()!.find((pc) => pc.slug !== PHONE_PC)!);
    await kit.flow.scan();
    await kit.pick(SAMSUNG);
    await settle();
  };

  const codes = () => record.mock.calls.map(([event]) => event.code);

  it.each([
    ['refused_at_once', 'blocked', 'tv_accept_blocked'],
    ['refused', 'refused', 'tv_accept_refused'],
    ['unreachable', 'unreachable', 'tv_accept_unreachable'],
  ])('says %s of the app as %s, and tells only the code', async (error, failure, code) => {
    await mount([PHONE]);
    pairing.answer.mockResolvedValue({ tv: null, error });
    await kit.flow.scan();
    await kit.flow.choose(MINE);

    expect([kit.flow.phase(), kit.flow.failure()]).toEqual(['failed', failure]);
    expect(record.mock.calls).toEqual([[{ kind: 'command-failure', module: 'tv', code }]]);
  });

  it('keeps the old screen for a question that nobody answered', async () => {
    await onPhone();
    expect(kit.flow.phase()).toBe('expired');
    expect(codes()).toEqual(['tv_accept_expired']);
  });

  it.each([
    ['tv_off', 'standby', 'Ligue “Samsung UN50” e tente de novo.'],
    ['tv_unreachable', 'unreachable', 'Veja se “Samsung UN50” está ligada e no mesmo Wi-Fi.'],
  ])('never opens the waiting screen after %s', async (agentError, failure, how) => {
    await mount([PHONE]);
    pairing.start.mockRejectedValue(new HttpErrorResponse({ status: 502, error: { agentError } }));
    await kit.flow.scan();
    await kit.flow.choose(MINE);

    expect([kit.flow.phase(), kit.flow.failure()]).toEqual(['failed', failure]);
    expect(kit.flow.failureText().how).toBe(how);
    expect(pairing.answer).not.toHaveBeenCalled();
  });

  it('asks by this phone when the PC does not reach the TV', async () => {
    await mount([PC, PHONE]);
    kit.permission.ask.mockResolvedValue('unreachable');
    await onPc();

    expect(pairing.start).toHaveBeenCalledExactlyOnceWith('phone-1');
    expect(kit.flow.byPhone()).toBe(true);
    expect(codes()[0]).toBe('tv_accept_unreachable');
  });

  it.each([
    ['two TVs have the same name', [MINE, { ...MINE, id: 'phone-2' }]],
    ['the phone sees only another TV', [{ ...MINE, name: 'Quarto' }]],
    ['the phone sees no TV', []],
  ])('asks no TV by the phone when %s', async (_, near) => {
    await mount([PC, PHONE], near);
    kit.permission.ask.mockResolvedValue('unreachable');
    await onPc();

    expect(pairing.start).not.toHaveBeenCalled();
    expect([kit.flow.phase(), kit.flow.failure()]).toEqual(['failed', 'unreachable']);
  });

  it('does not search again for a failure that is not of the network', async () => {
    await mount([PC, PHONE]);
    kit.permission.ask.mockResolvedValue('unsupported');
    await onPc();

    expect(kit.api.scan).not.toHaveBeenCalledWith(PHONE_PC);
    expect(kit.flow.failure()).toBe('unsupported');
  });
});
