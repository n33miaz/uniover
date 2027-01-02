import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { PcAvailability, PcSummary } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatusPort } from '../../core/status/home-status.port';
import { knownPc } from './home-card-state';
import { HomePcCard } from './home-pc-card';

interface Shortcut {
  readonly id: 'mouse' | 'keyboard' | 'screen' | 'files';
  readonly path: string;
  readonly label: string;
  readonly icon: string;
}

// What the PC declares and what the account may use, with the names the PC module gives them (a module does not import from
// another). The module and the API check again: this only keeps out of sight what they would refuse.
const SCREEN = { capability: 'pc.screen.v1', permission: 'pc:screen' };
const FILES = { capability: 'pc.files.v1', permission: 'pc:files' };

/** The drawings of the PC module, in the same 24 px grid and 2 px stroke. */
const ICONS = {
  mouse: 'M12 3a6 6 0 0 1 6 6v6a6 6 0 0 1-12 0V9a6 6 0 0 1 6-6z M12 7v3.5',
  keyboard:
    'M5.5 6h13a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z M6.5 10h.01 M10 10h.01 M14 10h.01 M17.5 10h.01 M8 14h8',
  screen:
    'M5 4.5h14a2 2 0 0 1 2 2V14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z M8.5 20h7 M12 16v4',
  files: 'M3.5 7a2 2 0 0 1 2-2h3.8l2.2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
  power: 'M12 3.5V11 M7.2 6.6a7.5 7.5 0 1 0 9.6 0',
};

/**
 * The PC in its card: straight to the mouse, the keyboard, the screen, the files and the power window (lock, suspend and
 * turn off, each with its own confirmation there). Everything comes from what the home already read; the only thing asked
 * here is a new try of a reading that failed.
 */
@Component({
  selector: 'app-home-pc-controls',
  imports: [RouterLink],
  templateUrl: './home-pc-controls.html',
  styleUrl: './home-pc-controls.css',
})
export class HomePcControls {
  private readonly home = inject(HomeStatusPort).status;
  private readonly availability = inject(PcAvailability);
  private readonly session = inject(SessionState);
  private readonly connectivity = inject(ConnectivityService);
  private readonly card = inject(HomePcCard);
  protected readonly retrying = signal(false);

  protected readonly powerIcon = ICONS.power;
  protected readonly places = [1, 2, 3, 4, 5];

  private readonly pc = computed(() => knownPc(this.home(), this.availability.status()));
  protected readonly view = computed(() => {
    if (!this.connectivity.online()) return 'no-network';
    if (this.home().serviceDown) return 'no-service';
    const pc = this.pc();
    if (!pc) return this.card.failed() ? 'failed' : 'waiting';
    return pc.online ? 'on' : 'off';
  });

  /** The PC in use in the list of the person: whose it is and what its owner allows. */
  private readonly listed = computed(() => {
    const pc = this.pc();
    return pc?.pcs?.find(({ id }) => id !== undefined && id === pc.agentId) ?? null;
  });
  private readonly permissions = computed(() => this.session.user()?.permissions ?? []);

  protected readonly shortcuts = computed<readonly Shortcut[]>(() => {
    const declared = this.pc()?.capabilities ?? [];
    const permitted = (permission: string) => this.permissions().includes(permission);
    const mayScreen = this.session.role() === 'owner' || permitted(SCREEN.permission);
    const all: Shortcut[] = [
      {
        id: 'mouse',
        path: '/pc/mouse',
        label: $localize`:@@home.pc.mouse:Mouse`,
        icon: ICONS.mouse,
      },
      {
        id: 'keyboard',
        path: '/pc/teclado',
        label: $localize`:@@home.pc.keyboard:Teclado`,
        icon: ICONS.keyboard,
      },
    ];
    if (mayScreen && this.allows('screen') && declared.includes(SCREEN.capability)) {
      all.push({
        id: 'screen',
        path: '/pc/tela',
        label: $localize`:@@home.pc.screen:Tela`,
        icon: ICONS.screen,
      });
    }
    // The files stay with the owner of the PC, whatever was shared.
    const own = !this.listed()?.shared;
    if (own && permitted(FILES.permission) && declared.includes(FILES.capability)) {
      all.push({
        id: 'files',
        path: '/pc/arquivos',
        label: $localize`:@@home.pc.files:Arquivos`,
        icon: ICONS.files,
      });
    }
    return all;
  });
  protected readonly power = computed(() => this.allows('power'));

  /** Another PC of the person that is connected and can turn this one on, as the module offers; `null` without one. */
  protected readonly helper = computed<PcSummary | null>(() => {
    const pc = this.pc();
    const owner = this.session.isAuthenticated() && this.session.role() === 'owner';
    if (!pc || !owner || this.listed()?.shared) return null;
    const others = pc.pcs?.filter(({ id }) => id !== undefined && id !== pc.agentId);
    return others?.find((other) => other.online && !other.shared) ?? null;
  });

  protected async retry(): Promise<void> {
    if (this.retrying()) return;
    this.retrying.set(true);
    try {
      await this.card.refresh();
    } finally {
      this.retrying.set(false);
    }
  }

  /** A PC of the person has no limit; of a shared one, only what its owner is known to allow. */
  private allows(scope: 'screen' | 'power'): boolean {
    const listed = this.listed();
    return !listed?.shared || (listed.scopes?.includes(scope) ?? false);
  }
}
