import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { GuestSummary } from '../../core/auth/auth-api';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { TvPeople } from '../../core/tv-people/tv-people';
import { PeopleApi } from './people-api';
import { PersonTvs } from './person-page.tvs';
import { SystemApi } from './system-api';

const PERSON: GuestSummary = {
  id: 'g1',
  displayName: 'Bia',
  email: 'bia@exemplo.com',
  createdAt: '2026-10-19T15:00:00Z',
  disabledAt: null,
  pausedAt: null,
  permissions: ['module:tv'],
  managesPeople: false,
};
const tv = (id: string, name: string, own = true) => ({ id, name, isDefault: false, own });
const problem = (status: number, kind = '') =>
  new HttpErrorResponse({ status, error: { type: `https://uniover.app/problems/${kind}` } });

describe('PersonTvs', () => {
  const api = { tvs: vi.fn() };
  const system = { tvAccess: vi.fn() };
  const tvPeople = { change: vi.fn() };

  beforeEach(() => {
    api.tvs.mockReset().mockResolvedValue([tv('t1', 'Sala'), tv('t2', 'Quarto')]);
    system.tvAccess.mockReset().mockResolvedValue([{ userId: 'g1', tvIds: ['t1'] }]);
    tvPeople.change.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        { provide: PeopleApi, useValue: api },
        { provide: SystemApi, useValue: system },
        { provide: TvPeople, useValue: tvPeople },
      ],
    });
  });

  async function settle(fixture: ComponentFixture<PersonTvs>) {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  }

  async function render(person = PERSON) {
    const fixture = TestBed.createComponent(PersonTvs);
    fixture.componentRef.setInput('person', person);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const field = (name: string) =>
      [...el.querySelectorAll('label')]
        .find((label) => label.textContent?.includes(name))!
        .querySelector('input')!;
    const button = (label: string) =>
      [...el.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!;
    const press = async (target: HTMLElement) => {
      target.click();
      await settle(fixture);
    };
    const alert = () => el.querySelector('[role="alert"]')?.textContent?.trim();
    return { fixture, el, field, button, press, alert };
  }

  it('shows a loading state until both the TVs and the access list arrive', async () => {
    system.tvAccess.mockReturnValue(new Promise(() => undefined));
    const { el } = await render();
    expect(el.querySelector('app-loading-skeleton')).not.toBeNull();
    expect(el.querySelector('section')).toBeNull();
  });

  it.each([
    ['the account has no TV', []],
    ['every TV belongs to another account', [tv('t9', 'De outra conta', false)]],
  ])('shows nothing when %s', async (_, tvs) => {
    api.tvs.mockResolvedValue(tvs);
    const { el } = await render();
    expect(el.textContent?.trim()).toBe('');
  });

  it('starts with every switch off for a person missing from the access list', async () => {
    system.tvAccess.mockResolvedValue([{ userId: 'other', tvIds: ['t1', 't2'] }]);
    const { field } = await render();
    expect(system.tvAccess).toHaveBeenCalledExactlyOnceWith(['g1']);
    expect(field('Sala').checked).toBe(false);
    expect(field('Quarto').checked).toBe(false);
  });

  it('ignores Save while nothing differs from what the server has', async () => {
    const { field, button, press } = await render();
    const save = button('Salvar');
    expect(save.getAttribute('aria-disabled')).toBe('true');
    await press(field('Quarto'));
    expect(save.getAttribute('aria-disabled')).toBeNull();
    await press(field('Quarto'));
    expect(save.getAttribute('aria-disabled')).toBe('true');
    await press(save);
    expect(tvPeople.change).not.toHaveBeenCalled();
  });

  it('reports unsaved work only between a change and its save', async () => {
    const { field, button, press } = await render();
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.hasUnsaved()).toBe(false);
    await press(field('Quarto'));
    expect(unsaved.hasUnsaved()).toBe(true);
    await press(button('Salvar'));
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('counts the TVs leaving, and cancelling keeps the marks and returns to Save', async () => {
    system.tvAccess.mockResolvedValue([{ userId: 'g1', tvIds: ['t1', 't2'] }]);
    const { el, field, button, press } = await render();
    await press(field('Sala'));
    await press(field('Quarto'));
    await press(button('Salvar'));
    expect(el.querySelector('.question')?.textContent).toBe('Tirar 2 TVs de Bia?');
    expect(document.activeElement).toBe(el.querySelector('.confirm'));
    await press(button('Cancelar'));
    expect(el.querySelector('.confirm')).toBeNull();
    expect(document.activeElement).toBe(button('Salvar'));
    expect(field('Sala').checked).toBe(false);
    expect(field('Quarto').checked).toBe(false);
    expect(tvPeople.change).not.toHaveBeenCalled();
  });

  it('withdraws the question when a switch changes', async () => {
    const { el, field, button, press } = await render();
    await press(field('Sala'));
    await press(button('Salvar'));
    await press(field('Quarto'));
    expect(el.querySelector('.confirm')).toBeNull();
    expect(tvPeople.change).not.toHaveBeenCalled();
  });

  it('locks the switches and does not send twice while a save is running', async () => {
    let finish!: () => void;
    tvPeople.change.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { fixture, el, field, button, press } = await render();
    await press(field('Quarto'));
    await press(button('Salvar'));
    expect(el.querySelector('fieldset')!.disabled).toBe(true);
    await press(button('Salvar'));
    expect(tvPeople.change).toHaveBeenCalledTimes(1);
    finish();
    await settle(fixture);
    expect(el.querySelector('fieldset')!.disabled).toBe(false);
  });

  it.each([
    ['a generic failure', problem(500), 'Não deu para salvar. Tente de novo.'],
    ['no connection', problem(0), 'Sem sinal. Tente de novo quando voltar.'],
    [
      'a missing confirmation',
      problem(403, 'step-up-required'),
      'Faltou a confirmação. Nada mudou.',
    ],
  ])('explains %s when nothing was saved, until the next change', async (_, error, text) => {
    tvPeople.change.mockRejectedValue(error);
    const { el, field, button, press, alert } = await render();
    await press(field('Quarto'));
    await press(button('Salvar'));
    expect(alert()).toBe(text);
    expect(el.textContent).not.toContain('Pronto');
    expect(field('Quarto').checked).toBe(true);
    await press(field('Quarto'));
    expect(alert()).toBeUndefined();
  });

  it('drops the success notice on the next change', async () => {
    const { el, field, button, press } = await render();
    await press(field('Quarto'));
    await press(button('Salvar'));
    expect(el.textContent).toContain('Pronto');
    await press(field('Quarto'));
    expect(el.textContent).not.toContain('Pronto');
  });

  it('emits the person with the saved permissions and closes the sheet', async () => {
    const { fixture, el, button, press } = await render({ ...PERSON, permissions: [] });
    const changed = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);
    await press(button('Ver Permissões'));
    fixture.debugElement
      .query(By.css('app-people-permissions-sheet'))
      .triggerEventHandler('saved', { id: 'g1', permissions: ['module:tv'] });
    await settle(fixture);
    expect(changed).toHaveBeenCalledExactlyOnceWith(PERSON);
    expect(el.querySelector('app-people-permissions-sheet')).toBeNull();
  });

  it('closes the permission sheet without emitting anything', async () => {
    const { fixture, el, button, press } = await render({ ...PERSON, permissions: [] });
    const changed = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);
    await press(button('Ver Permissões'));
    fixture.debugElement
      .query(By.css('app-people-permissions-sheet'))
      .triggerEventHandler('closed');
    await settle(fixture);
    expect(changed).not.toHaveBeenCalled();
    expect(el.querySelector('app-people-permissions-sheet')).toBeNull();
  });
});
