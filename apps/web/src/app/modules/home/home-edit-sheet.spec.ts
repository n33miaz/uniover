import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WidgetPref } from '../../core/modules/module-prefs';
import { HomeEditSheet } from './home-edit-sheet';

const initial: WidgetPref[] = [
  { id: 'tv', size: 'small', enabled: true },
  { id: 'training', size: 'wide', enabled: true },
];

function tapAcrossBounds(
  dialog: HTMLDialogElement,
  downTarget: Element,
  upTarget: Element,
  down: { x: number; y: number },
  up: { x: number; y: number },
): void {
  const pointerDown = Object.assign(
    new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: down.x, clientY: down.y }),
    { isPrimary: true },
  );
  downTarget.dispatchEvent(pointerDown);
  upTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: up.x, clientY: up.y }));
}

@Component({
  imports: [HomeEditSheet],
  template: `<app-home-edit-sheet
    [widgets]="widgets()"
    (applied)="applied = $event"
    (cancelled)="cancelled = true"
  />`,
})
class Host {
  widgets = signal(initial);
  applied: readonly WidgetPref[] | null = null;
  cancelled = false;
}

describe('HomeEditSheet', () => {
  async function render(saved?: WidgetPref[]) {
    const fixture = TestBed.createComponent(Host);
    if (saved) fixture.componentInstance.widgets.set(saved);
    await fixture.whenStable();
    return { host: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, fixture };
  }

  it('opens as a modal dialog with a single conclude action in the centered header', async () => {
    const { el } = await render();
    const dialog = el.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBe('sheet-title');
    expect(dialog.querySelector('h2')?.textContent?.trim()).toBe('Personalizar');
    expect(dialog.querySelector('.footer')).toBeNull();
    expect(dialog.querySelectorAll('.head button')).toHaveLength(1);
    expect(dialog.querySelector('.done')?.textContent?.trim()).toBe('Concluir');
  });

  it('puts the initial focus on the title, not on the first arrow', async () => {
    const { el } = await render();
    const title = el.querySelector<HTMLElement>('#sheet-title')!;
    expect(title.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(title);
  });

  it('restores the visible modules and order before applying', async () => {
    // A ordem salva já não é a do catálogo: "Voltar ao Padrão" a devolve, não só reabilita os módulos.
    const { host, el, fixture } = await render([
      { id: 'training', size: 'small', enabled: true },
      { id: 'tv', size: 'wide', enabled: true },
    ]);
    const order = () =>
      Array.from(el.querySelectorAll('[data-id]')).map((r) => r.getAttribute('data-id'));
    expect(order()).toEqual(['training', 'tv']);
    el.querySelector<HTMLButtonElement>('.down')!.click();
    const checkbox = el.querySelectorAll<HTMLInputElement>('.show input')[1];
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    el.querySelector<HTMLButtonElement>('.restore')!.click();
    await fixture.whenStable();
    expect(order()).toEqual(['tv', 'training']);
    el.querySelector<HTMLButtonElement>('.primary')!.click();
    expect(host.applied?.map((item) => item.id)).toEqual(['tv', 'training']);
    expect(host.applied?.every((item) => item.enabled)).toBe(true);
    expect(host.applied?.every((item) => item.size === 'small')).toBe(true);
  });

  it('disables moving up the first and down the last, with accessible names', async () => {
    const { el } = await render();
    const up = el.querySelectorAll<HTMLButtonElement>('.up');
    const down = el.querySelectorAll<HTMLButtonElement>('.down');
    expect(up[0].disabled).toBe(true);
    expect(down[1].disabled).toBe(true);
    expect(down[0].getAttribute('aria-label')).toBe('Descer TV');
    expect(up[1].getAttribute('aria-label')).toBe('Subir Treino');
  });

  it('applies the edited order and visibility', async () => {
    const { host, el, fixture } = await render();
    el.querySelector<HTMLButtonElement>('.down')!.click();
    await fixture.whenStable();
    const checkbox = el.querySelectorAll<HTMLInputElement>('.show input')[1];
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    el.querySelector<HTMLButtonElement>('.primary')!.click();
    expect(host.applied?.map((w) => w.id)).toEqual(['training', 'tv']);
    expect(host.applied?.[1].enabled).toBe(false);
  });

  it('names each switch after its module and has no size choice or explanatory text', async () => {
    const { el } = await render();
    const labels = Array.from(el.querySelectorAll('.show input')).map((i) =>
      i.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Mostrar TV na Início', 'Mostrar Treino na Início']);
    expect(el.querySelectorAll('.size, .hint')).toHaveLength(0);
  });

  it('cancels with the native cancel event (Esc)', async () => {
    const { host, el } = await render();
    el.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(host.cancelled).toBe(true);
  });

  it('cancels on the backdrop, keeps clicks inside open, and waits for the exit motion', async () => {
    const { host, el } = await render();
    const dialog = el.querySelector('dialog')!;
    Object.defineProperty(dialog, 'getBoundingClientRect', {
      value: () => ({ left: 10, top: 10, right: 300, bottom: 500 }),
    });

    const row = el.querySelector('.row')!;
    tapAcrossBounds(dialog, row, row, { x: 20, y: 20 }, { x: 20, y: 20 });
    tapAcrossBounds(dialog, dialog, row, { x: 0, y: 0 }, { x: 20, y: 20 });
    tapAcrossBounds(dialog, row, dialog, { x: 20, y: 20 }, { x: 0, y: 0 });
    tapAcrossBounds(dialog, dialog, dialog, { x: 20, y: 20 }, { x: 20, y: 20 });
    expect(host.cancelled).toBe(false);

    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    dialog.getAnimations = () =>
      [
        { finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } },
      ] as unknown as Animation[];
    tapAcrossBounds(dialog, dialog, dialog, { x: 0, y: 0 }, { x: 0, y: 0 });
    expect(dialog.classList.contains('closing')).toBe(true);
    expect(host.cancelled).toBe(false);

    finish();
    await vi.waitFor(() => expect(host.cancelled).toBe(true));
  });

  it('lists the planned modules too, each with its name and its own glyph', async () => {
    // A folha copia a lista ao abrir: a lista completa tem de estar pronta antes da primeira renderização.
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.widgets.set([
      ...initial,
      ...['health', 'monitor', 'network', 'backup', 'notifications', 'pc'].map((id) => ({
        id,
        size: 'small' as const,
        enabled: true,
      })),
    ]);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const names = Array.from(el.querySelectorAll('.row .name')).map((n) => n.textContent?.trim());
    expect(names).toEqual([
      'TV',
      'Treino',
      'Saúde e Eventos',
      'Monitor dos Serviços',
      'Rede da Casa',
      'Backup de Fotos',
      'Avisos',
      'PC',
    ]);
    const drawings = Array.from(el.querySelectorAll('.row .ico')).map((icon) =>
      Array.from(icon.querySelectorAll('path'))
        .map((path) => path.getAttribute('d'))
        .join('|'),
    );
    expect(new Set(drawings).size).toBe(8);
  });

  it('goes down before telling the parent, and a second tap during the exit changes nothing', async () => {
    const { host, el } = await render();
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    const dialog = el.querySelector('dialog')!;
    dialog.getAnimations = () =>
      [
        { finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } },
      ] as unknown as Animation[];

    el.querySelector<HTMLButtonElement>('.primary')!.click();
    expect(dialog.classList.contains('closing')).toBe(true);
    expect(host.applied).toBeNull();

    dialog.dispatchEvent(new Event('cancel', { cancelable: true })); // tarde demais para cancelar
    end();
    await vi.waitFor(() => expect(host.applied).not.toBeNull());
    expect(host.cancelled).toBe(false);
  });

  it('reorders by dragging the handle over another row', async () => {
    const { host, el, fixture } = await render();
    const rows = el.querySelectorAll<HTMLElement>('.row');
    const doc = el.ownerDocument;
    (doc as { elementFromPoint?: unknown }).elementFromPoint = () => rows[1];
    const grip = rows[0].querySelector('.grip')!;
    // O jsdom recusa capturar um ponteiro que não está ativo; este toque é sintético.
    el.querySelector<HTMLElement>('.rows')!.setPointerCapture = () => undefined;
    grip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    grip.dispatchEvent(new Event('pointermove', { bubbles: true }));
    grip.dispatchEvent(new Event('pointerup', { bubbles: true }));
    await fixture.whenStable();
    el.querySelector<HTMLButtonElement>('.primary')!.click();
    expect(host.applied?.map((w) => w.id)).toEqual(['training', 'tv']);
  });

  describe('a drag and its pointer', () => {
    const pointer = (type: string, pointerId: number) =>
      Object.assign(new MouseEvent(type, { bubbles: true }), { pointerId });

    async function dragUp() {
      const { el, fixture } = await render();
      const list = el.querySelector<HTMLElement>('.rows')!;
      const rows = () => Array.from(el.querySelectorAll<HTMLElement>('.row'));
      const order = () => rows().map((row) => row.dataset['id']);
      const grip = (id: string) => el.querySelector<HTMLElement>(`[data-id="${id}"] .grip`)!;
      let over = 'tv';
      (el.ownerDocument as { elementFromPoint?: unknown }).elementFromPoint = () =>
        el.querySelector(`[data-id="${over}"]`);
      // O jsdom não captura ponteiro: só registra quem pediu a captura.
      const captured: Element[] = [];
      for (const node of [list, grip('training')]) {
        node.setPointerCapture = () => captured.push(node);
      }
      const send = async (target: Element, type: string, pointerId = 1) => {
        target.dispatchEvent(pointer(type, pointerId));
        await fixture.whenStable();
      };
      await send(grip('training'), 'pointerdown');
      await send(grip('training'), 'pointermove');
      expect(order()).toEqual(['training', 'tv']);
      const hover = async (id: string, pointerId = 1) => {
        over = id;
        await send(list, 'pointermove', pointerId);
      };
      const active = () => el.querySelector('.row.dragging') !== null;
      return { list, captured, grip, send, hover, order, active };
    }

    it('ends an upward drag released away from the handle', async () => {
      const { list, captured, send, hover, order, active } = await dragUp();
      // A captura fica na lista, que não muda de lugar quando as linhas trocam.
      expect(captured).toEqual([list]);
      await send(list, 'pointerup');
      expect(active()).toBe(false);
      await hover('tv');
      expect(order()).toEqual(['training', 'tv']);
    });

    it('ends with the order it has when the capture is lost', async () => {
      const { list, send, order, active } = await dragUp();
      await send(list, 'lostpointercapture');
      expect(active()).toBe(false);
      expect(order()).toEqual(['training', 'tv']);
    });

    it('follows only the pointer that started it', async () => {
      const { list, grip, send, hover, order, active } = await dragUp();
      await send(grip('tv'), 'pointerdown', 2);
      await hover('tv', 2);
      await send(list, 'pointerup', 2);
      expect(active()).toBe(true);
      expect(order()).toEqual(['training', 'tv']);
      await hover('tv');
      expect(order()).toEqual(['tv', 'training']);
    });
  });
});
