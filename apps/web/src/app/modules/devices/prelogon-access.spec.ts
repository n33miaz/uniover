import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DevicesApi } from './devices-api';
import { PRELOGON_REFRESH_MS, PrelogonAccess } from './prelogon-access';

describe('PrelogonAccess', () => {
  const prelogonAvailable = vi.fn();
  const navigate = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    prelogonAvailable.mockReset().mockResolvedValue(true);
    navigate.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: DevicesApi, useValue: { prelogonAvailable } },
        { provide: Router, useValue: { navigate } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  async function render(connected = false) {
    const fixture = TestBed.createComponent(PrelogonAccess);
    fixture.componentRef.setInput('agentId', 'a1');
    fixture.componentRef.setInput('name', 'PC de casa');
    fixture.componentRef.setInput('connected', connected);
    const settle = async (ms = 0) => {
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(ms);
      fixture.detectChanges();
    };
    await settle();
    const button = () => (fixture.nativeElement as HTMLElement).querySelector('button');
    return { fixture, settle, button };
  }

  it('shows one action, with the name of the PC, when the PC waits for a sign-in', async () => {
    const { button } = await render();
    expect(button()?.textContent?.trim()).toBe('Entrar no Windows');
    expect(button()?.getAttribute('aria-label')).toBe('Entrar no Windows de PC de casa');
    button()!.click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/pc'], {
      queryParams: { entrada: 'a1' },
      state: { prelogon: true },
    });
  });

  it('shows nothing when the PC does not report the mode ready', async () => {
    prelogonAvailable.mockResolvedValue(false);
    const { button, settle } = await render();
    expect(button()).toBeNull();
    prelogonAvailable.mockResolvedValue(true);
    await settle(PRELOGON_REFRESH_MS);
    expect(button()).not.toBeNull();
  });

  it('stops asking when the server does not know the route', async () => {
    prelogonAvailable.mockResolvedValue(null);
    const { button, settle } = await render();
    await settle(PRELOGON_REFRESH_MS * 3);
    expect(button()).toBeNull();
    expect(prelogonAvailable).toHaveBeenCalledOnce();
  });

  it('hides the action on a failed read and asks again', async () => {
    prelogonAvailable.mockRejectedValueOnce(new Error('rede'));
    const { button, settle } = await render();
    expect(button()).toBeNull();
    await settle(PRELOGON_REFRESH_MS);
    expect(button()).not.toBeNull();
  });

  it('asks nothing about a connected PC, and hides the action when it connects', async () => {
    const { fixture, button, settle } = await render(true);
    expect(prelogonAvailable).not.toHaveBeenCalled();
    fixture.componentRef.setInput('connected', false);
    await settle();
    expect(button()).not.toBeNull();
    fixture.componentRef.setInput('connected', true);
    await settle(PRELOGON_REFRESH_MS * 2);
    expect(button()).toBeNull();
    expect(prelogonAvailable).toHaveBeenCalledOnce();
  });
});
