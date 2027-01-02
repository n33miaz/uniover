import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import type { FamilyTime as Usage } from '../../shared/usage/usage-days';
import { familyModule, familyTime } from '../../shared/usage/usage-week-test-kit';
import { FamilyApi } from './family-api';
import { FamilyTime } from './family-time';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('FamilyTime', () => {
  const usage = vi.fn<(userId: string) => Promise<Usage>>();

  beforeEach(() => {
    usage.mockReset();
    TestBed.configureTestingModule({
      providers: [{ provide: FamilyApi, useValue: { usage } }],
    });
  });

  async function render(entering = false) {
    const fixture = TestBed.createComponent(FamilyTime);
    fixture.componentRef.setInput('userId', 'user-1');
    fixture.componentRef.setInput('entering', entering);
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
      await Promise.resolve();
    }
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('asks for the usage after the first render and shows loading shapes while pending', async () => {
    const answer = deferred<Usage>();
    usage.mockReturnValue(answer.promise);
    const { el } = await render();

    expect(usage).toHaveBeenCalledTimes(1);
    expect(usage).toHaveBeenCalledWith('user-1');
    expect(el.querySelector('app-loading-frame')).not.toBeNull();
    expect(el.querySelector('app-usage-week-shape')).not.toBeNull();
  });

  it('renders the usage week in the card when a module is measured', async () => {
    usage.mockResolvedValue(
      familyTime(familyModule('tv'), familyModule('pc', { measured: false })),
    );
    const { el } = await render();

    expect(el.querySelector('.use.ui-card app-usage-week')).not.toBeNull();
  });

  it.each([
    ['all modules are not measured', familyTime(familyModule('tv', { measured: false }))],
    ['there are no modules', familyTime()],
  ])('hides the section when %s', async (_name, result) => {
    usage.mockResolvedValue(result);
    const { el } = await render();

    expect(el.querySelector('section')).toBeNull();
  });

  it('hides the section when the usage request is 404', async () => {
    usage.mockRejectedValue(new HttpErrorResponse({ status: 404 }));
    const { el } = await render();

    expect(el.querySelector('section')).toBeNull();
  });

  it('shows an alert and retry, then renders the usage week after recovery', async () => {
    usage
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 500 }))
      .mockResolvedValueOnce(familyTime(familyModule('tv')));
    const { fixture, el } = await render();

    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    const retry = [...el.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === 'Tentar de Novo',
    );
    expect(retry).toBeDefined();

    retry!.click();
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
      await Promise.resolve();
    }
    fixture.detectChanges();

    expect(usage).toHaveBeenCalledTimes(2);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector('.use.ui-card app-usage-week')).not.toBeNull();
  });

  it('adds ui-rise to group-body only when entering is true', async () => {
    usage.mockResolvedValue(familyTime(familyModule('tv')));

    const closed = await render(false);
    expect(closed.el.querySelector('.group-body')?.classList.contains('ui-rise')).toBe(false);

    const opened = await render(true);
    expect(opened.el.querySelector('.group-body')?.classList.contains('ui-rise')).toBe(true);
  });
});
