import { Injectable, computed, inject } from '@angular/core';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PcSharing } from './pc-sharing';
import { PC_ABS_CAPABILITY } from './screen-touch';

/** O que o PC declara quando a tela está ligada nele (`pc_screen`). */
export const PC_SCREEN_CAPABILITY = 'pc.screen.v1';
/** The PC also answers with only the blocks that changed since the image on show (`base` of `s.get`). */
export const PC_SCREEN_BLOCKS_CAPABILITY = 'pc.screen.blocks.v1';
export const PC_SCREEN_PERMISSION = 'pc:screen';

/**
 * Se a conta pode ver a tela do PC: o dono ou o convidado com a permissão `pc:screen` (só a que a API mandou: sem a lista
 * carregada, o convidado não a tem), e com o PC declarando a capacidade (ou seja, com `pc_screen` ligado nele). O PC é
 * o da própria conta ou um compartilhado com ela, e nesse só com a tela liberada por quem o compartilhou. Sem isso a entrada e a página ficam escondidas.
 */
@Injectable({ providedIn: 'root' })
export class PcScreenAccess {
  private readonly availability = inject(PcAvailability);
  private readonly session = inject(SessionState);
  private readonly sharing = inject(PcSharing);

  readonly accountCanView = computed(
    () =>
      this.session.isAuthenticated() &&
      (this.session.role() === 'owner' ||
        (this.session.role() === 'guest' &&
          (this.session.user()?.permissions?.includes(PC_SCREEN_PERMISSION) ?? false))),
  );

  readonly allowed = computed(
    () =>
      this.accountCanView() &&
      this.sharing.can('screen') &&
      this.availability.capabilities().includes(PC_SCREEN_CAPABILITY),
  );

  /** O PC também entende o toque na imagem (`pc.abs.v1`): sem isso a tela só se vê. */
  readonly touch = computed(
    () => this.allowed() && this.availability.capabilities().includes(PC_ABS_CAPABILITY),
  );

  /** The PC knows `base`; one of before refuses a request that has it. */
  readonly blocks = computed(
    () => this.allowed() && this.availability.capabilities().includes(PC_SCREEN_BLOCKS_CAPABILITY),
  );
}
