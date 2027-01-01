import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AdminMark } from './admin-mark';
import { PageTopBar } from './page-top-bar';

@Component({
  imports: [AdminMark, PageTopBar],
  template: `<!-- eslint-disable @angular-eslint/template/i18n -->
    <app-page-top-bar
      [title]="title()"
      [backLabel]="backLabel()"
      (back)="backCount = backCount + 1"
    >
      <app-admin-mark />
      <button pageTopBarActions type="button">Mais opções</button>
    </app-page-top-bar> `,
})
class HostWithActions {
  title = signal('Configurações');
  backLabel = signal<string | null>('Voltar');
  backCount = 0;
}

@Component({
  imports: [PageTopBar],
  template: `<!-- eslint-disable @angular-eslint/template/i18n --><app-page-top-bar
      title="Perfil"
      backLabel="Voltar"
    />`,
})
class HostWithoutActions {}

describe('PageTopBar', () => {
  let fixture: ComponentFixture<HostWithActions>;
  let el: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(HostWithActions);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  it('renders the title in the middle column between two side areas', () => {
    const head = el.querySelector('.head')!;
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Configurações');
    expect(head.children).toHaveLength(3);
    expect(head.children[1].querySelector('h1')).not.toBeNull();
  });

  it('emits back when the circular button is pressed', () => {
    el.querySelector<HTMLButtonElement>('.back')!.click();
    expect(fixture.componentInstance.backCount).toBe(1);
  });

  it('projects the actions on the right', () => {
    const action = el.querySelector('.actions [pageTopBarActions]');
    expect(action?.textContent?.trim()).toBe('Mais opções');
  });

  it('projects the admin mark before the actions inside the actions area', () => {
    const actions = el.querySelector('.actions')!;
    expect(Array.from(actions.children).map((child) => child.tagName.toLowerCase())).toEqual([
      'app-admin-mark',
      'button',
    ]);
    expect(actions.children[1].hasAttribute('pageTopBarActions')).toBe(true);
  });

  it('reflects backLabel in the back button aria-label and updates it', () => {
    const back = el.querySelector<HTMLButtonElement>('.back')!;
    expect(back.getAttribute('aria-label')).toBe('Voltar');

    fixture.componentInstance.backLabel.set('Retornar');
    fixture.detectChanges();

    expect(back.getAttribute('aria-label')).toBe('Retornar');
  });

  it('sets the title length CSS property and updates it when the title changes', () => {
    const title = el.querySelector('h1')!;
    expect(title.style.getPropertyValue('--title-len')).toBe(String('Configurações'.length));

    fixture.componentInstance.title.set('Perfil');
    fixture.detectChanges();

    expect(title.style.getPropertyValue('--title-len')).toBe(String('Perfil'.length));
  });

  it('shows no back button when there is no back label, keeping the side reserved', () => {
    @Component({
      imports: [PageTopBar],
      template: `<!-- eslint-disable @angular-eslint/template/i18n --><app-page-top-bar
          title="Início"
        />`,
    })
    class HostWithoutBack {}
    const bare = TestBed.createComponent(HostWithoutBack);
    bare.detectChanges();
    const el2 = bare.nativeElement as HTMLElement;
    expect(el2.querySelector('.back')).toBeNull();
    expect(el2.querySelector('.head')?.children).toHaveLength(3);
  });

  it('keeps the actions side reserved when there is no action', () => {
    const empty = TestBed.createComponent(HostWithoutActions);
    empty.detectChanges();
    const actions = (empty.nativeElement as HTMLElement).querySelector('.actions');
    expect(actions).not.toBeNull();
    expect(actions!.childElementCount).toBe(0);
  });

  it.each([null, ''])('removes the back button when the label becomes %j', (label) => {
    fixture.componentInstance.backLabel.set(label);
    fixture.detectChanges();
    expect(el.querySelector('.back')).toBeNull();

    fixture.componentInstance.backLabel.set('Retornar');
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.back')!.click();

    expect(fixture.componentInstance.backCount).toBe(1);
  });

  it('does not emit back when a projected action is pressed', () => {
    el.querySelector<HTMLButtonElement>('[pageTopBarActions]')!.click();
    expect(fixture.componentInstance.backCount).toBe(0);
  });

  it('does not submit a surrounding form from the back button', () => {
    expect(el.querySelector<HTMLButtonElement>('.back')!.type).toBe('button');
  });

  it('leaves out content that is not marked as an action', () => {
    @Component({
      imports: [PageTopBar],
      template: `<!-- eslint-disable @angular-eslint/template/i18n --><app-page-top-bar
          title="Perfil"
        >
          <button type="button">Sem marca</button>
        </app-page-top-bar>`,
    })
    class HostWithUnmarkedContent {}
    const unmarked = TestBed.createComponent(HostWithUnmarkedContent);
    unmarked.detectChanges();

    expect((unmarked.nativeElement as HTMLElement).textContent?.trim()).toBe('Perfil');
  });
});
