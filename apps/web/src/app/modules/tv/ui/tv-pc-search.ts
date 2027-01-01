import {
  Component,
  OnDestroy,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { PressFx } from '../../../shared/ui/press-fx';
import { AddFoundTv, AddPc, AddScanStatus, PHONE_PC, TvAddApi } from '../data/tv-add-api';
import { addFailureText, addNoListText } from '../data/tv-add-failure';
import { tvShortName } from '../data/tv-name';
import { TvStore } from '../data/tv-store';
import type { TvSummary } from '../data/tv-types';

interface Look {
  readonly pc: AddPc;
  readonly status: AddScanStatus;
  readonly items: readonly AddFoundTv[];
}

/** What the page says after the PCs looked: one sentence and what one tap does. */
interface Answer {
  readonly text: string;
  readonly act: 'retry' | 'choose' | 'open';
  /** `open`: the TV of the account that the PC controls. */
  readonly tv?: TvSummary;
}

/**
 * A TV without a PC was opened where only a PC could reach it: the PCs of the account that are on look for it, with no
 * tap. Nothing tells yet which TV of the PC is the one of the phone, so a TV of the same kind is only shown to the person,
 * who says which it is; with none of the kind, this one is not there.
 */
@Component({
  selector: 'app-tv-pc-search',
  imports: [PressFx],
  template: `
    @if (answer(); as told) {
      <p role="status">{{ told.text }}</p>
      <button #act type="button" class="ui-btn secondary" appPressFx (click)="run(told, act)">
        @switch (told.act) {
          @case ('retry') {
            <ng-container i18n="@@tv.pc-search.retry">Tentar de Novo</ng-container>
          }
          @case ('choose') {
            <ng-container i18n="@@tv.pc-search.choose">Escolher a TV</ng-container>
          }
          @case ('open') {
            <ng-container i18n="@@tv.pc-search.open">Abrir Esta TV</ng-container>
          }
        }
      </button>
    } @else {
      <p role="status" i18n="@@tv.pc-search.looking">Procurando esta TV pelo PC…</p>
    }
  `,
  styles: `
    /* Its share of the height does not depend on what it says: what is above stays put when the answer comes. */
    :host {
      display: flex;
      flex: 1 1 0;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: var(--space-3);
      padding: 0 var(--space-6);
      color: var(--a-ink2);
      text-align: center;
      text-wrap: balance;
    }
    p {
      margin: 0;
    }
  `,
})
export class TvPcSearch implements OnDestroy {
  private readonly api = inject(TvAddApi);
  private readonly store = inject(TvStore);

  readonly tv = input.required<TvSummary>();
  /** The person has to say which TV it is, in "Conectar nova TV". */
  readonly connect = output<HTMLElement>();

  protected readonly answer = signal<Answer | null>(null);
  /** Only the last search counts. */
  private turn = 0;

  constructor() {
    let last: string | null = null;
    effect(() => {
      // The list is read again often: only another TV starts another search.
      const { id } = this.tv();
      if (id === last) return;
      last = id;
      untracked(() => void this.look());
    });
  }

  ngOnDestroy(): void {
    this.turn++;
  }

  protected run(answer: Answer, button: HTMLElement): void {
    if (answer.act === 'retry') void this.look();
    else if (answer.act === 'open' && answer.tv) this.store.selectTv(answer.tv.id);
    else this.connect.emit(button);
  }

  private async look(): Promise<void> {
    const turn = ++this.turn;
    this.answer.set(null);
    const answer = await this.ask().catch((): Answer => {
      const { title, how } = addNoListText();
      return { text: `${title}. ${how}`, act: 'retry' };
    });
    if (turn === this.turn) this.answer.set(answer);
  }

  private async ask(): Promise<Answer> {
    const on = (await this.api.pcs()).filter((pc) => pc.slug !== PHONE_PC && pc.online);
    const free = on.filter((pc) => !pc.inUse);
    const looks = await Promise.all(free.map((pc) => this.lookBy(pc)));
    const seen = looks.map((one) => ({ ...one, items: one.items.filter((tv) => this.isKind(tv)) }));
    // One the PC does not control yet comes first: the controlled one already has a way of its own.
    const found =
      seen.find((one) => one.items.some((tv) => !tv.controlled)) ??
      seen.find((one) => one.items.length > 0);
    if (found) return this.sawSome(found);

    const by = (status: AddScanStatus) => names(looks.filter((one) => one.status === status));
    if (by('ok')) {
      return {
        text: $localize`:@@tv.pc-search.absent:O PC ${by('ok')}:pc: não encontrou esta TV na rede dele.`,
        act: 'retry',
      };
    }
    const silent = names(looks.filter(({ status }) => status === 'failed' || status === 'busy'));
    if (silent) {
      return {
        text: $localize`:@@tv.pc-search.silent:O PC ${silent}:pc: não respondeu à procura.`,
        act: 'retry',
      };
    }
    if (by('unsupported')) {
      const { title, how } = addFailureText('unsupported');
      return { text: `${title}. ${how}`, act: 'retry' };
    }
    return on.length > free.length
      ? {
          text: $localize`:@@tv.pc-search.in-use:O PC compartilhado com você já controla outra TV.`,
          act: 'retry',
        }
      : {
          text: $localize`:@@tv.pc-search.off:Para usar daqui, ligue um PC na mesma rede da TV.`,
          act: 'retry',
        };
  }

  private async lookBy(pc: AddPc): Promise<Look> {
    const { status, items } = await this.api
      .scan(pc.slug)
      .catch(() => ({ status: 'failed' as const, items: [] }));
    return { pc, status, items };
  }

  private isKind(tv: AddFoundTv): boolean {
    const { kind } = this.tv();
    return kind === null || tv.kind === kind;
  }

  private sawSome({ pc, items }: Look): Answer {
    const tvs = this.store.tvs() ?? [];
    const own = tvs.find((tv) => tv.agentSlug === pc.slug || tv.id === pc.tvId);
    if (own && items.every((tv) => tv.controlled)) {
      const name = own.name || tvShortName(own, tvs);
      return {
        text: $localize`:@@tv.pc-search.controls:O PC ${pc.name}:pc: já controla uma TV deste tipo. Se for esta mesma, use ${name}:tv:.`,
        act: 'open',
        tv: own,
      };
    }
    return {
      text:
        items.length === 1
          ? $localize`:@@tv.pc-search.one:O PC ${pc.name}:pc: vê uma TV deste tipo na rede dele. Confirme se é esta.`
          : $localize`:@@tv.pc-search.many:O PC ${pc.name}:pc: vê ${items.length}:count: TVs deste tipo na rede dele. Escolha qual é esta.`,
      act: 'choose',
    };
  }
}

function names(looks: readonly Look[]): string {
  return looks.map((one) => one.pc.name).join(', ');
}
