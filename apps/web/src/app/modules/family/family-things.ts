import { Component, computed, input, linkedSignal, model, signal } from '@angular/core';
import { ModuleIcon } from '../../shared/usage/module-icon';
import type { Kind, Offer, Share } from './family-api';
import { optionsOf, rowsOf, withModule, withOption, withThing } from './family-shares';

const LABELS: Record<string, { readonly all: string; readonly pick: string }> = {
  'module:tv': {
    all: $localize`:@@family.all.tv:Todas as TVs`,
    pick: $localize`:@@family.pick.tv:Escolher TVs`,
  },
  'module:pc': {
    all: $localize`:@@family.all.pc:Todos os PCs`,
    pick: $localize`:@@family.pick.pc:Escolher PCs`,
  },
  'module:climate': {
    all: $localize`:@@family.all.climate:Todos os ares`,
    pick: $localize`:@@family.pick.climate:Escolher ares`,
  },
  'module:vacuum': {
    all: $localize`:@@family.all.vacuum:Todos os aspiradores`,
    pick: $localize`:@@family.pick.vacuum:Escolher aspiradores`,
  },
};

const OPTIONS: Record<string, string> = {
  screen: $localize`:@@family.option.screen:Ver a tela`,
  power: $localize`:@@family.option.power:Desligar`,
};

/** What is given, module by module. Two things or more are chosen all together, or one by one after a touch. */
@Component({
  selector: 'app-family-things',
  imports: [ModuleIcon],
  template: `
    <div class="ui-group">
      @for (item of items(); track item.offer.module) {
        <div class="module">
          <label class="ui-row">
            <span class="ui-tile"><app-module-icon [module]="item.offer.module" /></span>
            <span class="ui-row-text">
              <span class="ui-row-title">{{ item.title }}</span>
              @if (item.later) {
                <span class="ui-row-sub" i18n="@@family.later">E o que vier depois</span>
              }
            </span>
            <input
              type="checkbox"
              role="switch"
              class="ui-switch"
              [checked]="item.on"
              (change)="toggle(item.offer, $any($event.target).checked)"
            />
          </label>
          @if (item.pick; as pick) {
            <button
              type="button"
              class="ui-row one"
              [attr.aria-expanded]="open().has(item.offer.module)"
              (click)="unfold(item.offer.module)"
            >
              <span class="ui-row-text">{{ pick }}</span>
              <svg class="go" viewBox="0 0 24 24" aria-hidden="true">
                <path [attr.d]="'M6 9l6 6 6-6'" />
              </svg>
            </button>
            @if (open().has(item.offer.module)) {
              <div class="ui-collapse fold" [animate.leave]="'leaving'">
                <div class="ui-collapse-inner">
                  @for (thing of item.offer.things; track thing.id) {
                    <label class="ui-row one">
                      <span class="ui-row-text">
                        <span class="ui-row-title">{{ thing.name }}</span>
                      </span>
                      <input
                        type="checkbox"
                        role="switch"
                        class="ui-switch"
                        [checked]="item.has(thing.id)"
                        (change)="pickThing(item.offer, thing.id, $any($event.target).checked)"
                      />
                    </label>
                  }
                </div>
              </div>
            }
          }
          @if (item.options.length > 0) {
            <div class="ui-collapse fold" [animate.leave]="'leaving'">
              <div class="ui-collapse-inner">
                @for (option of item.options; track option.id) {
                  <label class="ui-row one">
                    <span class="ui-row-text">
                      <span class="ui-row-title">{{ option.name }}</span>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      class="ui-switch"
                      [checked]="option.on"
                      (change)="allow(item.offer, option.id, $any($event.target).checked)"
                    />
                  </label>
                }
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
  host: { '[class.still]': '!touched()', '(click)': 'touched.set(true)' },
  styles: `
    label {
      cursor: pointer;
    }
    label:active {
      background: var(--a-elev);
    }
    .ui-row:focus-visible {
      outline-offset: -3px;
    }
    .module + .module,
    .module .ui-row.one {
      border-top: 1px solid var(--a-line);
    }
    /* What is inside a module starts where its name starts. */
    .one {
      padding-left: calc(var(--space-4) + 40px + var(--space-3));
    }
    input,
    button {
      scroll-margin-bottom: var(--family-save-room, 0px);
    }
    .go {
      flex: none;
      width: 20px;
      height: 20px;
      fill: none;
      stroke: var(--a-ink3);
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    [aria-expanded='true'] .go {
      rotate: 180deg;
    }
    /* The height follows a transition, so a second tap in the middle turns it back from where it is. */
    .fold,
    .fold.leaving {
      animation: none;
    }
    .fold.leaving {
      grid-template-rows: 0fr;
      opacity: 0;
      pointer-events: none;
    }
    @media (prefers-reduced-motion: no-preference) {
      .go {
        transition: rotate var(--dur-base) var(--ease-out);
      }
      :host(:not(.still)) .fold {
        transition:
          grid-template-rows var(--dur-base) var(--ease-out),
          opacity var(--dur-base) var(--ease-out);
      }
      @starting-style {
        :host(:not(.still)) .fold {
          grid-template-rows: 0fr;
          opacity: 0;
        }
      }
    }
  `,
})
export class FamilyThings {
  readonly offers = input.required<readonly Offer[]>();
  readonly kind = input.required<Kind>();
  readonly shares = model.required<readonly Share[]>();

  /** The module whose list starts open. */
  readonly unfolded = input<string | null>(null);

  /** The modules with the list of things open. */
  protected readonly open = linkedSignal<ReadonlySet<string>>(
    () => new Set([this.unfolded()].filter((module) => module !== null)),
  );

  /** Until the first touch nothing opens or closes by itself in front of the person. */
  protected readonly touched = signal(false);

  protected readonly items = computed(() =>
    this.offers().map((offer) => {
      const rows = rowsOf(this.shares(), offer.module);
      const all = rows.some(({ itemId }) => itemId === null);
      const labels = LABELS[offer.module];
      const single = offer.things.length === 1 || !labels;
      return {
        offer,
        // The list is one, and is always called the same.
        title: !labels
          ? $localize`:@@family.all.shopping:Lista de compras`
          : single
            ? offer.things[0].name
            : labels.all,
        pick: single ? null : labels.pick,
        /** The family also receives what is connected later. */
        later: single && !!labels && this.kind() === 'family' && (all || rows.length === 0),
        on: single ? rows.length > 0 : all,
        has: (id: string) => all || rows.some(({ itemId }) => itemId === id),
        options: (rows.length > 0 ? optionsOf(offer) : []).map((id) => ({
          id,
          name: OPTIONS[id],
          on: rows.every(({ scopes }) => scopes.includes(id)),
        })),
      };
    }),
  );

  protected toggle(offer: Offer, on: boolean): void {
    // To a guest goes only what was chosen: the one thing there is, not the ones to come.
    const one = this.kind() === 'guest' && LABELS[offer.module] && offer.things.length === 1;
    this.shares.update((shares) =>
      on && one
        ? withThing(shares, offer, offer.things[0].id, true)
        : withModule(shares, offer, on),
    );
  }

  protected pickThing(offer: Offer, id: string, on: boolean): void {
    this.shares.update((shares) => withThing(shares, offer, id, on));
  }

  protected allow(offer: Offer, scope: string, on: boolean): void {
    this.shares.update((shares) => withOption(shares, offer, scope, on));
  }

  protected unfold(module: string): void {
    this.open.update((open) => {
      const next = new Set(open);
      if (!next.delete(module)) next.add(module);
      return next;
    });
  }
}
