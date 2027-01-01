import { Signal, computed, inject } from '@angular/core';
import { canUseModule } from '../../core/auth/guest-home';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { SessionState } from '../../core/session/session-state';
import { TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { SettingsGlyphName } from './settings-glyph';

interface ListedTour {
  /** The module of the catalogue the tour explains. */
  readonly module: string;
  readonly glyph: SettingsGlyphName;
  readonly title: string;
}

export interface OfferedTour extends ListedTour {
  readonly link: string;
  /** First segment of the address: the name the shell knows the tour by. */
  readonly area: string;
}

/** Every tour of the app, in the order of the page: a new one is one more line here. */
const TOURS: readonly ListedTour[] = [
  { module: 'tv', glyph: 'tv', title: $localize`:@@tours.tv:Controle da TV` },
  { module: 'pc', glyph: 'desktop', title: $localize`:@@tours.pc:Controle do PC` },
  { module: 'training', glyph: 'dumbbell', title: $localize`:@@tours.training:Treino` },
  { module: 'climate', glyph: 'climate', title: $localize`:@@tours.climate:Controle do Ar` },
  { module: 'vacuum', glyph: 'vacuum', title: $localize`:@@tours.vacuum:Controle do Aspirador` },
];

/** The tours this account can see now: only of modules it may use and that already open (the PC needs a computer, the vacuum the app). */
export function offeredTours(): Signal<readonly OfferedTour[]> {
  const { enabled } = inject(TOUR_CONFIG);
  const session = inject(SessionState);
  const registry = inject(ModuleRegistry);
  return computed(() =>
    (enabled ? TOURS : []).flatMap((tour) => {
      const module = registry.find(tour.module);
      const link = module ? registry.path(module) : null;
      return link && canUseModule(session.role(), session.knownPermissions(), tour.module)
        ? [{ ...tour, link, area: link.slice(1) }]
        : [];
    }),
  );
}
