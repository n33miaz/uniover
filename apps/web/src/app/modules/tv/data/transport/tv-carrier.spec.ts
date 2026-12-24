import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvSelection } from '../tv-selection';
import { AgentCarrier } from './agent-carrier';
import { NativeCarrier } from './native-carrier';
import { phoneCommandFailure } from './phone-errors';
import { type TvCarrier, type TvCommand, TvNotSent } from './tv-carrier';
import { TvTransport } from './tv-transport';

const KEY: TvCommand = { kind: 'key', key: 'OK' };
const POWER_OFF: TvCommand = { kind: 'power-off', safe: true };

const fakeCarrier = () => ({
  carries: vi.fn<TvCarrier['carries']>().mockReturnValue(true),
  send: vi.fn<TvCarrier['send']>().mockResolvedValue(null),
});

describe('TvNotSent', () => {
  it('is an error that keeps the failure to show', () => {
    const failure = phoneCommandFailure('unreachable');
    const error = new TvNotSent(failure);
    expect(error).toBeInstanceOf(Error);
    expect(error.failure).toBe(failure);
  });
});

describe('the choice of the TvCarrier', () => {
  const tvId = signal<string | null>('casa');
  let native: ReturnType<typeof fakeCarrier>;
  let agent: ReturnType<typeof fakeCarrier>;
  let transport: TvTransport;

  const rejection = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );

  beforeEach(() => {
    tvId.set('casa');
    native = fakeCarrier();
    agent = fakeCarrier();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvSelection, useValue: { tvId } },
        { provide: NativeCarrier, useValue: native },
        { provide: AgentCarrier, useValue: agent },
      ],
    });
    transport = TestBed.inject(TvTransport);
  });

  it('asks the phone about the kind of the command and the TV in use', async () => {
    await transport.send(POWER_OFF);
    expect(native.carries).toHaveBeenLastCalledWith('power-off', 'casa');
    tvId.set('phone:n1');
    expect(transport.carriesByPhone('text')).toBe(true);
    expect(native.carries).toHaveBeenLastCalledWith('text', 'phone:n1');
    native.carries.mockReturnValue(false);
    expect(transport.carriesByPhone('text')).toBe(false);
  });

  it('takes an empty answer of the phone as sent', async () => {
    expect(await transport.send(KEY)).toBeNull();
    expect(native.send).toHaveBeenCalledExactlyOnceWith(KEY, 'casa');
    expect(agent.send).not.toHaveBeenCalled();
  });

  it.each(['casa', null])('is the PC when the phone does not carry it (TV %s)', async (id) => {
    tvId.set(id);
    native.carries.mockReturnValue(false);
    agent.send.mockResolvedValue('already_off');
    expect(await transport.send(POWER_OFF)).toBe('already_off');
    expect(agent.send).toHaveBeenCalledExactlyOnceWith(POWER_OFF, id);
    expect(native.send).not.toHaveBeenCalled();
  });

  it('moves the same command to the PC, once, when nothing left the phone', async () => {
    native.send.mockRejectedValue(new TvNotSent(phoneCommandFailure('unreachable')));
    agent.send.mockResolvedValue('off');
    expect(await transport.send(POWER_OFF)).toBe('off');
    expect(native.send).toHaveBeenCalledTimes(1);
    expect(agent.send).toHaveBeenCalledExactlyOnceWith(POWER_OFF, 'casa');
  });

  it('shows the failure of the PC when both could not', async () => {
    const offline = new Error('offline');
    native.send.mockRejectedValue(new TvNotSent(phoneCommandFailure('unreachable')));
    agent.send.mockRejectedValue(offline);
    expect(await rejection(transport.send(KEY))).toBe(offline);
    expect(native.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an uncertain end', phoneCommandFailure('uncertain')],
    ['a refusal', phoneCommandFailure('failed')],
    ['an unexpected error', new TypeError('unexpected')],
  ])('stays with the phone after %s', async (_, failure) => {
    native.send.mockRejectedValue(failure);
    expect(await rejection(transport.send(KEY))).toBe(failure);
    expect(agent.send).not.toHaveBeenCalled();
  });

  describe('for a TV only of the phone', () => {
    beforeEach(() => tvId.set('phone:n1'));

    it('is never the PC, and the failure is the one to show', async () => {
      const failure = phoneCommandFailure('not_paired');
      native.send.mockRejectedValue(new TvNotSent(failure));
      expect(await rejection(transport.send(KEY))).toBe(failure);
      expect(agent.send).not.toHaveBeenCalled();
    });

    it('is nobody for a command the TV does not take', async () => {
      native.carries.mockReturnValue(false);
      expect(await rejection(transport.send(KEY))).toMatchObject({
        status: 502,
        error: { agentError: 'unsupported' },
      });
      expect(native.send).not.toHaveBeenCalled();
      expect(agent.send).not.toHaveBeenCalled();
    });
  });
});
