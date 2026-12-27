import { Component, Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ProgressSection } from '../progress/progress-section';
import { BodySection } from './body-section';

@Component({
  imports: [BodySection],
  template: `<!-- eslint-disable @angular-eslint/template/i18n -->
    <app-body-section heading="Medidas" glyph="ruler" [summary]="summary()" [(open)]="open">
      <p class="projected">Conteúdo</p>
    </app-body-section>
    <app-body-section heading="Fotos" glyph="camera" /> `,
})
class BodyHost {
  readonly summary = signal('');
  readonly open = signal(false);
}

@Component({
  imports: [ProgressSection],
  template: `<!-- eslint-disable @angular-eslint/template/i18n -->
    <app-progress-section heading="Semana" glyph="calendar" [summary]="summary()" [(open)]="open">
      <p class="projected">Conteúdo</p>
    </app-progress-section>
    <app-progress-section heading="Recordes" glyph="star" /> `,
})
class ProgressHost {
  readonly summary = signal('');
  readonly open = signal(false);
}

describe.each<[string, Type<BodyHost | ProgressHost>, string, string]>([
  ['BodySection', BodyHost, 'H2', 'Medidas'],
  ['ProgressSection', ProgressHost, 'H3', 'Semana'],
])('%s', (_name, host, headingTag, title) => {
  async function render() {
    const fixture = TestBed.createComponent(host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const buttons = el.querySelectorAll<HTMLButtonElement>('button.toggle');
    return { fixture, el, toggle: buttons[0], other: buttons[1] };
  }

  it('starts closed, with the title button inside the heading and no content', async () => {
    const { el, toggle } = await render();

    expect(toggle.parentElement?.tagName).toBe(headingTag);
    expect(toggle.type).toBe('button');
    expect(toggle.querySelector('.ui-row-title')?.textContent).toBe(title);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('.projected')).toBeNull();
  });

  it('shows the summary only while it has text', async () => {
    const { fixture, toggle } = await render();
    const summary = () => toggle.querySelector('.ui-row-sub');

    expect(summary()).toBeNull();

    fixture.componentInstance.summary.set('3 registros');
    await fixture.whenStable();
    expect(summary()?.textContent).toBe('3 registros');

    fixture.componentInstance.summary.set('');
    await fixture.whenStable();
    expect(summary()).toBeNull();
  });

  it('opens and closes on click and reports the state to the parent', async () => {
    const { fixture, el, toggle, other } = await render();

    toggle.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.open()).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelector('.projected')?.textContent).toBe('Conteúdo');
    expect(other.getAttribute('aria-expanded')).toBe('false');

    toggle.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.open()).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await vi.waitFor(() => expect(el.querySelector('.projected')).toBeNull());
  });

  it('follows the state set by the parent', async () => {
    const { fixture, el, toggle } = await render();

    fixture.componentInstance.open.set(true);
    await fixture.whenStable();

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelector('.projected')).not.toBeNull();
  });

  it('points each button to its own content region', async () => {
    const { fixture, el, toggle, other } = await render();

    toggle.click();
    other.click();
    await fixture.whenStable();

    const ids = [toggle, other].map((button) => button.getAttribute('aria-controls')!);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(el.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
    expect(el.querySelector(`[id="${ids[0]}"] .projected`)).not.toBeNull();
  });
});
