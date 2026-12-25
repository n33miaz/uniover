import { DOCUMENT } from '@angular/common';
import {
  ApplicationRef,
  EnvironmentInjector,
  Injectable,
  createComponent,
  effect,
  inject,
  untracked,
} from '@angular/core';
import {
  Router,
  type ActivatedRouteSnapshot,
  type CanDeactivateFn,
  type Route,
} from '@angular/router';
import { PcFiles } from '../data/pc-files';
import { PcConfirmSheet } from './confirm-sheet';

/**
 * Asks before the person leaves the PC control with a transfer on the way: the bytes go through its channel, which closes
 * with it. The question is attached to the route only while there is something to lose, so the route itself loads nothing
 * of the files.
 */
@Injectable({ providedIn: 'root' })
export class PcFilesLeave {
  private readonly files = inject(PcFiles);
  private readonly router = inject(Router);
  private readonly app = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly doc = inject(DOCUMENT);
  private asking: Promise<boolean> | null = null;

  constructor() {
    const guard: CanDeactivateFn<unknown> = () => this.mayLeave();
    let route: Route | null = null;
    effect(() => {
      const busy = this.files.busy();
      untracked(() => {
        if (busy && route === null) {
          route = pcRoute(this.router.routerState.snapshot.root);
          if (route) route.canDeactivate = [...(route.canDeactivate ?? []), guard];
        } else if (!busy && route !== null) {
          route.canDeactivate = route.canDeactivate?.filter((other) => other !== guard);
          route = null;
        }
      });
    });
  }

  /** Nothing on the way, or the person said it can stop. One question at a time. */
  mayLeave(): Promise<boolean> {
    if (!this.files.busy()) return Promise.resolve(true);
    this.asking ??= this.ask().finally(() => (this.asking = null));
    return this.asking;
  }

  private async ask(): Promise<boolean> {
    const leave = await new Promise<boolean>((resolve) => {
      const hostElement = this.doc.body.appendChild(this.doc.createElement('app-pc-confirm-sheet'));
      const sheet = createComponent(PcConfirmSheet, {
        environmentInjector: this.environment,
        hostElement,
      });
      sheet.setInput('heading', $localize`:@@pc.files.leave.title:Sair do Controle do PC?`);
      sheet.setInput(
        'text',
        $localize`:@@pc.files.leave.text:Há arquivos a caminho. Ao sair, eles param.`,
      );
      sheet.setInput('confirmLabel', $localize`:@@pc.files.leave.confirm:Sair`);
      let answer = false;
      sheet.instance.confirmed.subscribe(() => {
        answer = true;
        sheet.instance.close();
      });
      sheet.instance.closed.subscribe(() => {
        resolve(answer);
        sheet.destroy();
        hostElement.remove();
      });
      this.app.attachView(sheet.hostView);
    });
    if (leave) this.files.cancel();
    return leave;
  }
}

/** The route of the whole PC control: the outermost one with a screen at `/pc`. */
function pcRoute(root: ActivatedRouteSnapshot): Route | null {
  for (let at: ActivatedRouteSnapshot | null = root; at; at = at.firstChild) {
    const [first] = at.pathFromRoot.flatMap((step) => step.url);
    if (first?.path === 'pc' && at.routeConfig?.component) return at.routeConfig;
  }
  return null;
}
