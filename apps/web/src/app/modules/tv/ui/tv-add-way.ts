import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { AddPc, PHONE_PC } from '../data/tv-add-api';
import { TvAddFlowState } from '../data/tv-add-flow';
import { addTakenText } from '../data/tv-add-failure';
import { TvAddDevice } from './tv-add-scene';

/**
 * Who searches for the TVs, in a small control under the list: it opens the other ways (this phone, the PCs), each one that
 * cannot be used with its reason. A menu: the arrows move, only Enter or a tap chooses, because choosing searches again.
 */
@Component({
  selector: 'app-tv-add-way',
  imports: [RouterLink, TvAddDevice, TvIcon],
  templateUrl: './tv-add-way.html',
  styleUrl: './tv-add-way.css',
  host: {
    '(document:click)': 'leave($event.target)',
    '(focusout)': 'leave($event.relatedTarget)',
  },
})
export class TvAddWay {
  protected readonly flow = inject(TvAddFlowState);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly opener = viewChild<ElementRef<HTMLButtonElement>>('opener');

  protected readonly open = signal(false);

  protected isPhone(pc: AddPc | null): boolean {
    return pc?.slug === PHONE_PC;
  }

  /** Why a way cannot be used. One that is only off says it in a word, beside the name. */
  protected reason(pc: AddPc): string | null {
    switch (this.flow.pcState(pc)) {
      case 'no-tv':
        return $localize`:@@tv.add.pc.no-tv:Este PC não tem uma TV no UniOver.`;
      case 'taken':
        return !this.flow.pcChoosable(pc) && (pc.online || pc.shared) ? addTakenText() : null;
      default:
        return null;
    }
  }

  protected toggle(): void {
    this.open.update((open) => !open);
    if (!this.open()) return;
    // The focus goes to the way in use, or to the first one.
    const enter = () => {
      const items = this.items();
      (items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
    };
    afterNextRender(enter, { injector: this.injector });
  }

  protected use(pc: AddPc | null): void {
    if (!pc || !this.flow.pcChoosable(pc)) return;
    this.close();
    void this.flow.use(pc);
  }

  protected onKey(event: KeyboardEvent): void {
    const items = this.items();
    const at = items.indexOf(event.target as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
    if (to !== undefined) items.at(to % items.length)?.focus();
    else if (event.key === 'Escape') this.close();
    else return;
    // Escape closes the menu only, not the sheet around it.
    event.preventDefault();
    event.stopPropagation();
  }

  /** A tap or the focus went out of the control. */
  protected leave(to: EventTarget | null): void {
    if (to instanceof Node && !this.host.contains(to)) this.open.set(false);
  }

  private close(): void {
    this.open.set(false);
    this.opener()?.nativeElement.focus();
  }

  private items(): HTMLElement[] {
    return [...this.host.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  }
}
