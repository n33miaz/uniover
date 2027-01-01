import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChildren,
} from '@angular/core';
import { problemOf } from '../../core/auth/api-problem';
import { ClockService } from '../../core/time/clock.service';
import { PagedList } from '../../shared/usage/paged-list';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { FamilyActivityShape } from './family-activity-shape';
import { type Activity, activityText, activityWhen } from './family-activity-words';
import { FamilyApi } from './family-api';

const FIRST = 3;
const PAGE = 10;

/** "Atividades" of a person of the family: the last three lines, and a page more at each touch, in the same place. */
@Component({
  selector: 'app-family-activity',
  imports: [FamilyActivityShape, LoadingFrame],
  template: `
    @if (!gone()) {
      <section
        class="group late ui-collapse"
        aria-labelledby="family-activity"
        [animate.leave]="'leaving'"
      >
        <div class="ui-collapse-inner">
          <div class="group-body" [class.ui-rise]="entering()">
            <h2 id="family-activity" class="ui-section-label" i18n="@@family.activity">
              Atividades
            </h2>
            @if (list.items().length > 0) {
              <ul class="ui-group">
                @for (line of lines(); track line.id; let at = $index) {
                  <li #row class="ui-row" tabindex="-1">
                    <span class="ui-row-text" [class.soft]="at >= first">
                      <span class="ui-row-title">{{ line.text }}</span>&ngsp;
                      <span class="ui-row-sub">{{ line.when }}</span>
                    </span>
                  </li>
                }
              </ul>
            } @else if (waiting()) {
              <app-loading-frame
                label="Carregando as atividades…"
                i18n-label="@@family.activity.loading"
                [reload]="false"
                (retried)="list.again()"
              >
                <app-family-activity-shape />
              </app-loading-frame>
            } @else if (!list.failed()) {
              <p class="hint" i18n="@@family.activity.none">Nenhuma atividade ainda.</p>
            }
            @if (list.failed()) {
              <p class="ui-notice bad" role="alert" i18n="@@family.activity.failed">
                Não deu para ver as atividades.
              </p>
            }
            @if (!waiting()) {
              @if (list.failed() || list.cursor()) {
                <button
                  type="button"
                  class="ui-btn block"
                  [attr.aria-busy]="list.loading()"
                  (click)="more()"
                >
                  @if (list.failed()) {
                    <ng-container i18n="@@family.retry">Tentar de Novo</ng-container>
                  } @else {
                    <ng-container i18n="@@family.activity.more">Ver Mais</ng-container>
                  }
                </button>
              }
              @if (!list.failed()) {
                <p class="hint" i18n="@@family.activity.only-yours">
                  Aqui só aparece o que foi feito nas suas coisas.
                </p>
              }
            }
          </div>
        </div>
      </section>
    }
  `,
  styleUrl: './family.css',
})
export class FamilyActivity {
  private readonly api = inject(FamilyApi);
  private readonly now = inject(ClockService).now;
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly rows = viewChildren<ElementRef<HTMLElement>>('row');

  readonly userId = input.required<string>();
  /** The page is coming in for the first time. */
  readonly entering = input(false);

  protected readonly first = FIRST;
  protected readonly list = new PagedList<Activity>((cursor) =>
    this.api.activity(this.userId(), cursor ? PAGE : FIRST, cursor),
  );
  protected readonly lines = computed(() =>
    this.list.items().map((item) => ({
      id: `${item.module}/${item.id}`,
      text: activityText(item),
      when: activityWhen(item, this.now()),
    })),
  );
  private readonly answered = signal(false);
  /** Nothing came yet, and nothing went wrong. */
  protected readonly waiting = computed(
    () =>
      this.list.items().length === 0 &&
      !this.list.failed() &&
      (this.list.loading() || !this.answered()),
  );
  protected readonly gone = computed(() => problemOf(this.list.failed())?.status === 404);

  constructor() {
    afterNextRender(() => void this.list.more().then(() => this.answered.set(true)));
  }

  /** The focus goes to the first line that came, unless the person already moved on to another control. */
  protected async more(): Promise<void> {
    const before = this.list.items().length;
    await this.list.more();
    if (this.list.items().length === before || !this.host.isConnected) return;
    afterNextRender(
      () => {
        const active = document.activeElement;
        if (active && active !== document.body && !this.host.contains(active)) return;
        this.rows()[before]?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }
}
