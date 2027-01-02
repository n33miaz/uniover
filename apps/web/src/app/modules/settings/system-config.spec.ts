import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { SystemApi, SystemSettingValue } from './system-api';
import { SystemPage } from './system.page';
import { SystemTvSection } from './system-tv-section';
import { SystemHealthSection } from './system-health-section';

@Component({ selector: 'app-system-tv-section', template: '' })
class FakeTvSection {}

@Component({ selector: 'app-system-health-section', template: '' })
class FakeHealthSection {}

const initial: SystemSettingValue[] = [
  { key: 'training.off-contact', value: 'server@example.test', source: 'server' },
  { key: 'devices.max-per-guest', value: 2, source: 'server' },
  { key: 'devices.agent-offline-minutes', value: 10, source: 'server' },
  { key: 'tv.light-cleanup-enabled', value: true, source: 'server' },
  { key: 'tv.deep-cleanup-enabled', value: true, source: 'server' },
  { key: 'tv.deep-cleanup-memory-threshold-mb', value: 160, source: 'server' },
];

/** O botão pelo texto que a pessoa lê (o atributo `i18n` não existe no DOM renderizado). */
function buttonByText(el: HTMLElement, text: string): HTMLButtonElement {
  return Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes(text),
  )!;
}

describe('SystemPage configuration', () => {
  const api = {
    systemSettings: vi.fn(),
    saveSystemSetting: vi.fn(),
    resetSystemSetting: vi.fn(),
  };

  beforeEach(() => {
    api.systemSettings.mockReset().mockResolvedValue(initial);
    api.saveSystemSetting.mockReset().mockImplementation(async (key: string, value: unknown) => ({
      key,
      value,
      source: 'app',
    }));
    api.resetSystemSetting.mockReset().mockImplementation(async (key: string) => {
      const value = initial.find((item) => item.key === key)!;
      return value;
    });
    TestBed.configureTestingModule({ providers: [{ provide: SystemApi, useValue: api }] });
    TestBed.overrideComponent(SystemPage, {
      remove: { imports: [SystemHealthSection, SystemTvSection] },
      add: { imports: [FakeHealthSection, FakeTvSection] },
    });
  });

  afterEach(() => localStorage.clear());

  async function render(role: 'owner' | 'guest') {
    const session = TestBed.inject(SessionState);
    session.setToken('t', 600);
    session.setUser({ id: '1', email: 'a@b.c', displayName: 'Dono', role });
    const fixture = TestBed.createComponent(SystemPage);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows current values and source, then saves a changed limit', async () => {
    const { fixture, el } = await render('owner');
    expect(el.textContent).toContain('do serviço');
    const limit = el.querySelector<HTMLInputElement>('#guest-limit')!;
    expect(limit.value).toBe('2');
    limit.value = '4';
    limit.dispatchEvent(new Event('input'));
    el.querySelectorAll<HTMLFormElement>('form')[0].dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.saveSystemSetting).toHaveBeenCalledWith('devices.max-per-guest', 4);
    // Um salvar para o grupo, mas só o que mudou vai ao servidor.
    expect(api.saveSystemSetting).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('escolhido no app');
    expect(el.textContent).toContain('Configuração salva.');
  });

  it('does not request administrator settings for a guest', async () => {
    await render('guest');
    expect(api.systemSettings).not.toHaveBeenCalled();
  });

  it('saves the delay before an offline agent becomes an alert', async () => {
    const { fixture, el } = await render('owner');
    const delay = el.querySelector<HTMLInputElement>('#agent-offline-minutes')!;
    expect(delay.value).toBe('10');
    delay.value = '15';
    delay.dispatchEvent(new Event('input'));
    el.querySelectorAll<HTMLFormElement>('form')[0].dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    await fixture.whenStable();
    expect(api.saveSystemSetting).toHaveBeenCalledWith('devices.agent-offline-minutes', 15);
    expect(api.saveSystemSetting).toHaveBeenCalledTimes(1);
  });

  it('says so when only part of the devices group was saved', async () => {
    const { fixture, el } = await render('owner');
    const limit = el.querySelector<HTMLInputElement>('#guest-limit')!;
    const delay = el.querySelector<HTMLInputElement>('#agent-offline-minutes')!;
    limit.value = '4';
    limit.dispatchEvent(new Event('input'));
    delay.value = '15';
    delay.dispatchEvent(new Event('input'));
    api.saveSystemSetting
      .mockImplementationOnce(async (key: string, value: unknown) => ({
        key,
        value,
        source: 'app',
      }))
      .mockRejectedValueOnce(new Error('boom'));
    el.querySelectorAll<HTMLFormElement>('form')[0].dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.saveSystemSetting).toHaveBeenCalledTimes(2);
    expect(el.textContent).toContain('Uma parte foi salva e outra não');
    expect(el.textContent).not.toContain('Não foi possível salvar agora.');
    expect(delay.value).toBe('15');
  });

  it('no longer offers cloud photos in the system settings', async () => {
    const { el } = await render('owner');
    expect(el.querySelector('#photo-storage')).toBeNull();
    expect(el.querySelector('.bucket')).toBeNull();
    expect(el.textContent).not.toContain('Fotos na Nuvem');
    expect(el.textContent).not.toContain('nuvem privada');
    expect(el.textContent).not.toContain('Bucket');
  });

  it('shows the automatic cleanup switches and saves their values', async () => {
    const { fixture, el } = await render('owner');
    const light = el.querySelector<HTMLInputElement>('#light-cleanup')!;
    light.checked = false;
    light.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(api.saveSystemSetting).toHaveBeenCalledWith('tv.light-cleanup-enabled', false);
    expect(el.querySelector<HTMLInputElement>('#deep-cleanup-threshold')!.value).toBe('160');
  });

  it('puts the switch back when the server refuses the change', async () => {
    api.saveSystemSetting.mockRejectedValueOnce(new Error('offline'));
    const { fixture, el } = await render('owner');
    const light = el.querySelector<HTMLInputElement>('#light-cleanup')!;
    light.checked = false;
    light.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(light.checked).toBe(true);
    expect(el.textContent).toContain('Não foi possível salvar agora.');
  });

  it('has one save button per group of fields, none beside the switches', async () => {
    const { el } = await render('owner');
    const saves = Array.from(el.querySelectorAll('button'))
      .map((b) => b.textContent?.trim())
      .filter((text) => text?.startsWith('Salvar'));
    expect(saves).toEqual(['Salvar Dispositivos', 'Salvar Memória Mínima', 'Salvar Contato']);
  });

  it('shows a skeleton before the configuration arrives and an explicit retry after a failure', async () => {
    let reject!: (reason?: unknown) => void;
    api.systemSettings.mockReturnValueOnce(
      new Promise<readonly SystemSettingValue[]>((_resolve, fail) => (reject = fail)),
    );
    const session = TestBed.inject(SessionState);
    session.setToken('t', 600);
    session.setUser({ id: '1', email: 'a@b.c', displayName: 'Dono', role: 'owner' });
    const fixture = TestBed.createComponent(SystemPage);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('app-loading-skeleton app-loading-frame'),
    ).not.toBeNull();

    reject(new Error('offline'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Tentar de Novo');
  });

  it('restores all cleanup settings to their server defaults together', async () => {
    const { fixture, el } = await render('owner');
    buttonByText(el, 'Voltar ao Padrão da Limpeza').click();
    await fixture.whenStable();
    expect(api.resetSystemSetting).toHaveBeenCalledTimes(3);
  });

  it('reports a failed reading and each save in a notice, never as loose text', async () => {
    api.systemSettings.mockRejectedValueOnce(new Error('offline'));
    const { fixture, el } = await render('owner');
    const notice = el.querySelector<HTMLElement>('.config .ui-notice.bad')!;
    expect(notice.textContent).toContain('Não foi possível carregar as configurações.');

    buttonByText(notice, 'Tentar de Novo').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('.config .ui-notice.bad')).toBeNull();

    const light = el.querySelector<HTMLInputElement>('#light-cleanup')!;
    light.checked = false;
    light.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('.ui-notice.ok')?.textContent).toContain('Configuração salva.');
  });

  it('says what each switch of the cleanup and each field does, unless its name already says it', async () => {
    const { el } = await render('owner');
    const ids = ['off-contact', 'agent-offline-minutes', 'light-cleanup'];
    for (const id of [...ids, 'deep-cleanup', 'deep-cleanup-threshold']) {
      const hint = el.querySelector(`#${id}`)!.getAttribute('aria-describedby');
      expect(el.querySelector(`#${hint}`)?.textContent?.trim(), id).toBeTruthy();
    }
    expect(el.querySelector('#guest-limit')!.hasAttribute('aria-describedby')).toBe(false);
  });
});
