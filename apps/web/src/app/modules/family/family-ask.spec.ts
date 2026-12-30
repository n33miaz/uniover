import { TestBed } from '@angular/core/testing';
import { FamilyAsk } from './family-ask';

describe('FamilyAsk', () => {
  function show(busy = false) {
    const fixture = TestBed.createComponent(FamilyAsk);
    fixture.componentRef.setInput('question', 'Remover acesso?');
    fixture.componentRef.setInput('action', 'Remover');
    fixture.componentRef.setInput('busy', busy);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const buttons = element.querySelectorAll<HTMLButtonElement>('button');
    return { fixture, element, buttons };
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [FamilyAsk] });
  });

  it('renders the question, cancel button, and danger action', () => {
    const view = show();

    expect(view.element.querySelector('p')?.textContent?.trim()).toBe('Remover acesso?');
    expect(view.buttons[0].textContent?.trim()).toBe('Voltar');
    expect(view.buttons[1].textContent?.trim()).toBe('Remover');
    expect(view.buttons[1].classList.contains('danger')).toBe(true);
  });

  it('emits false on cancel and true on the danger action', () => {
    const view = show();
    const answers: boolean[] = [];
    view.fixture.componentInstance.answered.subscribe(answer => answers.push(answer));

    view.buttons[0].click();
    view.buttons[1].click();

    expect(answers).toEqual([false, true]);
  });

  it('disables only the danger action while busy and re-enables it afterward', () => {
    const view = show(true);

    expect(view.buttons[1].disabled).toBe(true);
    expect(view.buttons[0].disabled).toBe(false);

    view.fixture.componentRef.setInput('busy', false);
    view.fixture.detectChanges();

    expect(view.buttons[1].disabled).toBe(false);
    expect(view.buttons[0].disabled).toBe(false);
  });

  it('focuses the cancel button after the initial render', async () => {
    const view = show();

    await view.fixture.whenRenderingDone();

    expect(view.element.ownerDocument.activeElement).toBe(view.buttons[0]);
  });
});
