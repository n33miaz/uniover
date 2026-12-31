import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { DevicesApi } from './devices-api';
import { DevicesPage } from './devices.page';
import { InstallerOffers, readInstallerOffer } from './installer-offer';
import published from '../../../../public/conectar/instalador.json';

describe('DevicesPage deep link and connector', () => {
  const api = {
    list: vi.fn(),
    approve: vi.fn(),
    connectByCode: vi.fn(),
    undoConnect: vi.fn(),
    listOwn: vi.fn(),
    approveOwn: vi.fn(),
    deny: vi.fn(),
    revoke: vi.fn(),
  };
  const WINDOWS =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

  beforeEach(() => {
    localStorage.clear();
    // Um código que a API não sabe de quem é: a folha de sempre pede a confirmação.
    api.connectByCode
      .mockReset()
      .mockRejectedValue(new ApiProblem(409, 'pairing-confirmation-required', 'Confirme'));
    api.list.mockReset().mockResolvedValue([]);
    api.listOwn.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'ajustes/dispositivos', component: DevicesPage }]),
        { provide: DevicesApi, useValue: api },
      ],
    });
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  async function open(url: string) {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url, DevicesPage);
    await harness.fixture.whenStable();
    harness.detectChanges();
    return { harness, el: harness.routeNativeElement as HTMLElement };
  }

  it('opens the approval sheet with the code from the link, normalized, and drops it from the address', async () => {
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-pair-sheet')).not.toBeNull();
    });
    expect(el.querySelector<HTMLInputElement>('#pair-code')!.value).toBe('BCDF-2345');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
  });

  it('keeps other parameters when it drops the code', async () => {
    await open('/ajustes/dispositivos?codigo=bcdf2345&x=1');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos?x=1'));
  });

  it('reading the same code again after a failure tries again', async () => {
    api.connectByCode
      .mockReset()
      .mockRejectedValueOnce(new ApiProblem(409, 'guest-agent-limit', 'x'))
      .mockResolvedValue({ id: 'pc-1', name: 'PC da Sala' });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    const says = (text: string) =>
      vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('app-scan-connect')?.textContent).toContain(text);
      });
    await says('máximo de computadores');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
    harness.detectChanges();
    expect(api.connectByCode).toHaveBeenCalledTimes(1);

    await harness.navigateByUrl('/ajustes/dispositivos?codigo=bcdf2345');
    await says('PC da Sala conectado');
    expect(api.connectByCode).toHaveBeenCalledTimes(2);
  });

  it('opens nothing when the link has no code', async () => {
    const { el } = await open('/ajustes/dispositivos');
    expect(el.querySelector('app-pair-sheet')).toBeNull();
  });

  it('does not open an empty sheet for an empty code, but still cleans the address', async () => {
    const { el } = await open('/ajustes/dispositivos?codigo=');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
    expect(el.querySelector('app-pair-sheet')).toBeNull();
  });

  it('opens the guest sheet with the code and an empty nickname for a guest with the TV', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, { useValue: { stepUpWithPassword: vi.fn() } });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Raphael',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-guest-pair-sheet')).not.toBeNull();
    });
    expect(el.querySelector('app-pair-sheet')).toBeNull();
    expect(el.querySelector<HTMLInputElement>('#guest-pair-code')!.value).toBe('BCDF-2345');
    expect(el.querySelector<HTMLInputElement>('#guest-pair-name')!.value).toBe('');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
    expect(api.list).not.toHaveBeenCalled();
  });

  it('opens the own-PC sheet for a guest without device permissions, never the administrator one', async () => {
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, { useValue: { stepUpWithPassword: vi.fn() } });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:training'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-guest-pair-sheet')).not.toBeNull();
    });
    expect(el.textContent).not.toContain('administrador');
    expect(el.querySelector('app-pair-sheet')).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('lets a guest with the TV download the connector on Windows and approve only his own PC', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { el } = await open('/ajustes/dispositivos');
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(link.textContent?.trim()).toBe('Baixar Programa');
    expect(link.getAttribute('href')).toBe('/conectar/conectar-uniover.cmd');
    // Sem lista de aparelhos nem "Parear aparelho" (isso é do administrador): só a aprovação do próprio PC.
    expect(Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Aprovar Este Computador',
    ]);
    expect(el.textContent).not.toContain('Peça ao administrador para aprovar.');
    expect(api.list).not.toHaveBeenCalled();
  });

  it('offers a guest the same installer as the connect page', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    const offers = { windows: signal(readInstallerOffer(published)), load: vi.fn() };
    TestBed.overrideProvider(InstallerOffers, { useValue: offers });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { el } = await open('/ajustes/dispositivos');
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(offers.load).toHaveBeenCalled();
    expect(link.getAttribute('href')).toBe('/conectar/uniover.exe');
    expect(link.getAttribute('download')).toBe('uniover.exe');
  });

  it('lets a guest with only the PC control download the connector and pair without a TV', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, { useValue: { stepUpWithPassword: vi.fn() } });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Alice',
      role: 'guest',
      permissions: ['module:pc'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-guest-pair-sheet')).not.toBeNull();
    });
    expect(el.querySelector('#guest-pair-name')).toBeNull();
    expect(el.querySelector<HTMLInputElement>('#guest-pair-code')!.value).toBe('BCDF-2345');
    expect(el.querySelector('a.download')).not.toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('gives a guest without device permissions the download and the own-PC approval', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:training'],
    });
    const { el } = await open('/ajustes/dispositivos');
    expect(el.querySelector('a.download')).not.toBeNull();
    expect(Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Aprovar Este Computador',
    ]);
    expect(el.textContent).not.toContain('Peça ao administrador para aprovar.');
  });

  it.each([
    [['module:tv'], 'Computador conectado. A sua TV já aparece no controle.'],
    [['module:pc'], 'Computador conectado. Ele já aparece na lista de computadores.'],
  ])('after a guest with %j pairs, says what to do next', async (permissions, message) => {
    const approveOwn = vi.fn().mockResolvedValue({ id: 'a1', name: 'PC' });
    Object.assign(api, { approveOwn });
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, {
      useValue: { stepUpWithPassword: vi.fn().mockResolvedValue({}) },
    });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Alice',
      role: 'guest',
      permissions,
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('#guest-pair-password')).not.toBeNull();
    });
    const password = el.querySelector<HTMLInputElement>('#guest-pair-password')!;
    password.value = 'minha-senha-123';
    password.dispatchEvent(new Event('input'));
    harness.detectChanges();
    el.querySelector<HTMLButtonElement>('app-guest-pair-sheet button[type="submit"]')!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.textContent).toContain(message);
    });
    expect(approveOwn).toHaveBeenCalledOnce();
  });

  it('after a guest refuses a code, says nothing was connected', async () => {
    Object.assign(api, { deny: vi.fn().mockResolvedValue(undefined) });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Alice',
      role: 'guest',
      permissions: ['module:pc'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    const refuse = () =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Não fui eu');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(refuse()).toBeDefined();
    });
    refuse()!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.textContent).toContain('Código recusado. Nenhum computador foi conectado.');
    });
  });

  it('offers Connect this PC only on Windows and opens its sheet', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    const { harness, el } = await open('/ajustes/dispositivos');
    const find = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;
    expect(find('Conectar Este PC').classList.contains('primary')).toBe(true);
    expect(el.textContent).not.toContain('abra esta tela nele');
    find('Conectar Este PC').click();
    harness.detectChanges();
    expect(el.querySelector('app-connect-sheet')).not.toBeNull();
    find('Fechar').click();
    harness.detectChanges();
    expect(el.querySelector('app-connect-sheet')).toBeNull();
  });

  it('on other systems hides the action and says the connector is for a Windows PC', async () => {
    const { el } = await open('/ajustes/dispositivos');
    const labels = Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).not.toContain('Conectar Este PC');
    expect(el.textContent).toContain('Para conectar um PC, abra esta tela nele (Windows).');
  });
});
