import {
  Component,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { PressFx } from '../../../shared/ui/press-fx';
import { AddFoundTv, AddPc, AddScanStatus, TvAddApi } from '../data/tv-add-api';
import { addFailureText, addNoListText } from '../data/tv-add-failure';
import { tvShortName } from '../data/tv-name';
import { type PcStep, TvPcOpen } from '../data/tv-pc-open';
import { awayText } from '../data/tv-store';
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
  readonly act: 'retry' | 'choose' | 'open' | 'bring-again' | 'bring' | 'bring-anyway';
  /** `open`: the TV of the account that the PC controls. */
  readonly tv?: TvSummary;
  /** A PC of the account needs an update: the way to it goes along. */
  readonly update?: boolean;
}

/**
 * A TV without a PC was opened where only a PC could reach it. The PC that is known to have it is asked first (`TvPcOpen`);
 * with no such way, the PCs of the account that are on look for it, with no
 * tap. Nothing tells yet which TV of the PC is the one of the phone, so a TV of the same kind is only shown to the person,
 * who says which it is; with none of the kind, this one is not there. What is said is the one thing that is missing: a PC that
 * is on, its update, or the permission that the TV gave to the phone.
 */
@Component({
  selector: 'app-tv-pc-search',
  imports: [PressFx, RouterLink],
  template: `
    @if (told(); as told) {
      <p role="status">{{ told.text }}</p>
      @if (told.update) {
        <a
          class="ui-btn secondary"
          routerLink="/ajustes/dispositivos"
          i18n="@@tv.pc-search.update-pc"
          >Atualizar o PC</a
        >
      }
      <button #act type="button" class="ui-btn secondary" appPressFx (click)="run(told, act)">
        @switch (told.act) {
          @case ('bring') {
            <ng-container i18n="@@tv.pc-search.bring">Trazer o PC</ng-container>
          }
          @case ('bring-anyway') {
            <ng-container i18n="@@tv.pc-search.bring-anyway">Usar Mesmo Assim</ng-container>
          }
          @case ('choose') {
            <ng-container i18n="@@tv.pc-search.choose">Escolher a TV</ng-container>
          }
          @case ('open') {
            <ng-container i18n="@@tv.pc-search.open">Abrir Esta TV</ng-container>
          }
          @default {
            <ng-container i18n="@@tv.pc-search.retry">Tentar de Novo</ng-container>
          }
        }
      </button>
      @if (told.act === 'bring-anyway') {
        <button
          type="button"
          class="ui-btn secondary"
          appPressFx
          (click)="pc.leave()"
          i18n="@@tv.pc-search.leave"
        >
          Deixar Como Está
        </button>
      }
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
  protected readonly pc = inject(TvPcOpen);

  readonly tv = input.required<TvSummary>();
  /** The person has to say which TV it is, in "Conectar nova TV". */
  readonly connect = output<HTMLElement>();

  private readonly answer = signal<Answer | null>(null);
  /** What the page says now; nothing while a PC is looked for or on its way. */
  protected readonly told = computed(() => {
    const step = this.pc.step();
    return step?.status === 'search' ? this.answer() : step && answerOf(step);
  });
  /** Only the last search counts. */
  private turn = 0;

  constructor() {
    effect(() => {
      // The list is read again often: only another TV, or another answer about its PC, starts another search.
      const step = this.pc.step();
      if (step?.status === 'search') untracked(() => void this.look());
    });
    effect(() => {
      const tv = this.tv();
      this.pc.step();
      untracked(() => this.pc.arrive(tv));
    });
  }

  ngOnDestroy(): void {
    this.turn++;
  }

  protected run(answer: Answer, button: HTMLElement): void {
    if (answer.act === 'retry') void this.look();
    else if (answer.act === 'open' && answer.tv) this.store.selectTv(answer.tv.id);
    else if (answer.act === 'choose') this.connect.emit(button);
    else this.pc.bring(answer.act === 'bring-anyway');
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
    const pcs = await this.api.reachablePcs();
    const on = pcs.filter((pc) => pc.online);
    const free = on.filter((pc) => !pc.inUse);
    const looks = await Promise.all(free.map((pc) => this.lookBy(pc)));
    const seen = looks.map((one) => ({ ...one, items: one.items.filter((tv) => this.isKind(tv)) }));
    // One the PC does not control yet comes first: the controlled one already has a way of its own.
    const found =
      seen.find((one) => one.pc.takesPermission && one.items.some((tv) => !tv.controlled)) ??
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
      const update = looks.some(({ pc, status }) => status === 'unsupported' && !pc.shared);
      return { text: `${title}. ${how}`, act: 'retry', update };
    }
    return on.length > free.length
      ? {
          text: $localize`:@@tv.pc-search.in-use:O PC compartilhado com você já controla outra TV.`,
          act: 'retry',
        }
      : { text: offText(pcs.filter((pc) => !pc.shared)), act: 'retry' };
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
    const { kind, isOwner } = this.tv();
    if (kind === 'samsung' && isOwner && !pc.shared) {
      return pc.takesPermission
        ? {
            text: $localize`:@@tv.pc-search.no-permission:Falta a permissão da TV no PC ${pc.name}:pc:. Abra esta TV no app do celular ou escolha a TV aqui.`,
            act: 'choose',
          }
        : {
            text: $localize`:@@tv.pc-search.old-pc:Atualize o UniOver no PC ${pc.name}:pc: para ele receber a permissão da TV.`,
            act: 'choose',
            update: true,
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

function answerOf(step: PcStep): Answer | null {
  switch (step.status) {
    case 'in_use': {
      // "a TV Sala", and not "a TV TV Sala".
      const name = step.inUseTv.replace(/^TV\s+/i, '');
      return {
        text: $localize`:@@tv.pc-search.taken:Outra pessoa está usando a TV ${name}:tv: por este PC.`,
        act: 'bring-anyway',
      };
    }
    case 'not_found':
      return {
        text: $localize`:@@tv.pc-search.not-found:O PC ${step.pc}:pc: não encontrou esta TV agora. A TV pode estar desligada.`,
        act: 'bring-again',
      };
    case 'failed':
      return {
        text: $localize`:@@tv.pc-search.failed:Não deu para abrir esta TV pelo PC agora.`,
        act: 'bring-again',
      };
    case 'elsewhere':
      return { text: awayText(), act: 'bring' };
    default:
      return null;
  }
}

/** None is on: the ones of the account, by name. */
function offText(pcs: readonly AddPc[]): string {
  const all = pcs.map((pc) => pc.name).join(', ');
  if (pcs.length > 1) {
    return $localize`:@@tv.pc-search.off-many:Para usar daqui, ligue um destes PCs na mesma rede da TV: ${all}:pcs:.`;
  }
  return all
    ? $localize`:@@tv.pc-search.off-one:Para usar daqui, ligue o PC ${all}:pc: na mesma rede da TV.`
    : $localize`:@@tv.pc-search.off:Para usar daqui, ligue um PC na mesma rede da TV.`;
}

function names(looks: readonly Look[]): string {
  return looks.map((one) => one.pc.name).join(', ');
}
