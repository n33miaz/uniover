import { HttpErrorResponse, HttpHeaders, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { StepUpService } from '../../core/auth/step-up/step-up.service';
import { DevicesApi } from './devices-api';
import { UnlockApprove } from './unlock-approve';

function problem(status: number, type = '', retryAfter?: string) {
  return new HttpErrorResponse({
    status,
    error: { type: `https://x/problems/${type}` },
    headers: retryAfter ? new HttpHeaders({ 'Retry-After': retryAfter }) : undefined,
  });
}

describe('unlock approve button', () => {
  const approveUnlock = vi.fn();
  const confirm = vi.fn();

  beforeEach(() => {
    approveUnlock.mockReset().mockResolvedValue(2);
    confirm.mockReset().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: DevicesApi, useValue: { approveUnlock } },
        { provide: StepUpService, useValue: { confirm } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  function render() {
    const fixture = TestBed.createComponent(UnlockApprove);
    fixture.componentRef.setInput('agentId', 'a1');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const button = () => el.querySelector<HTMLButtonElement>('.approve');
    const settle = async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
    };
    const tap = async () => {
      button()!.click();
      await settle();
    };
    return { el, button, tap, settle };
  }

  it('confirms with the passkey, asks once and shows the number of connections', async () => {
    const { el, button, settle } = render();
    button()!.click();
    button()!.click();
    await settle();

    expect(confirm).toHaveBeenCalledExactlyOnceWith('devices.pc-unlock');
    expect(approveUnlock).toHaveBeenCalledExactlyOnceWith('a1');
    expect(el.textContent).toContain('2 conexões abertas.');
  });

  it('sends nothing when the confirmation is cancelled', async () => {
    confirm.mockResolvedValue(false);
    const { el, button, tap } = render();
    await tap();

    expect(approveUnlock).not.toHaveBeenCalled();
    expect(button()!.disabled).toBe(false);
    expect(el.querySelector('p')).toBeNull();
  });

  it('leaves the page after a 404', async () => {
    approveUnlock.mockRejectedValue(problem(404));
    const { button, tap } = render();
    await tap();

    expect(button()).toBeNull();
  });

  it.each([
    ['12', 12],
    [undefined, 60],
  ])('stays off for the whole wait (Retry-After %s)', async (header, seconds) => {
    vi.useFakeTimers();
    approveUnlock.mockRejectedValue(problem(429, 'unlock-rate-limited', header));
    const { el, button, tap, settle } = render();
    await tap();

    expect(el.textContent).toContain('Muitas tentativas');
    vi.advanceTimersByTime((seconds - 1) * 1000);
    await settle();
    expect(button()!.disabled).toBe(true);

    vi.advanceTimersByTime(1000);
    await settle();
    expect(button()!.disabled).toBe(false);
    expect(el.querySelector('p')).toBeNull();
  });

  it('has its own sentence for each refusal', async () => {
    const refusals = [
      problem(0),
      problem(403, 'step-up-required'),
      problem(403, 'forbidden'),
      problem(409, 'unlock-in-progress'),
      problem(409, 'unlock-key-unknown'),
      problem(409, 'agent-outdated'),
      problem(502, 'unlock-codes-missing'),
      problem(502, 'unlock-not-opened'),
      problem(502, 'command-failed'),
      problem(503, 'agent-offline'),
      problem(504, 'agent-timeout'),
      problem(500, 'internal-error'),
    ];
    const { el, tap } = render();
    const seen = new Set<string>();
    for (const refusal of refusals) {
      approveUnlock.mockRejectedValueOnce(refusal);
      await tap();
      seen.add(el.querySelector('.error')!.textContent!.trim());
    }
    expect(seen.size).toBe(refusals.length);
  });
});

describe('DevicesApi unlock approval', () => {
  let api: DevicesApi;
  let http: HttpTestingController;
  const URL = '/api/v1/devices/agents/a1/unlock-approval';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(DevicesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('posts without a body and reads how many opened', async () => {
    const approved = api.approveUnlock('a1');
    const request = http.expectOne(URL);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    request.flush({ opened: 1, requested: 2, seconds: 120 });
    expect(await approved).toBe(1);
  });

  it.each([
    [true, ['pc.unlock.v1'], true],
    [false, ['pc.unlock.v1'], false],
    [true, [], false],
  ])('online %s with %j accepts approvals: %s', async (online, capabilities, unlock) => {
    const read = api.currentPc();
    http.expectOne('/api/v1/pc/status').flush({ agentId: 'g1', online, capabilities });
    expect((await read)?.unlock).toBe(unlock);
  });
});
