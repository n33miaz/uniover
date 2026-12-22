import { Component, input, output } from '@angular/core';

/** O aviso no centro da tela quando a TV perdeu o pareamento: só quem pode parear tem a ação de parear de novo. */
@Component({
  selector: 'app-tv-pairing-notice',
  templateUrl: './pairing-notice.html',
  styleUrl: './pairing-notice.css',
})
export class PairingNotice {
  /** O administrador, ou quem é dono do PC desta TV; as outras contas só sabem a quem pedir. */
  readonly canPair = input.required<boolean>();
  readonly pair = output<void>();
}
