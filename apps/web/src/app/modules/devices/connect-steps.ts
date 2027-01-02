import { NgTemplateOutlet } from '@angular/common';
import { Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ConnectPhase } from './connect-visit';
import type { ApprovedPc } from './devices-api';
import { DownloadHelp } from './download-help';
import type { InstallerOffer } from './installer-offer';
import { PcOwner } from './pc-owner';
import type { BrowserName } from './windows-pc';

/**
 * Os passos da instalação depois do primeiro, um de cada vez: esperar o download, abrir, instalar, aprovar, esperar o
 * computador e o fim. Só desenha e avisa o toque; quem sabe da visita, da conta e da vigia é a página.
 */
@Component({
  selector: 'app-connect-steps',
  imports: [RouterLink, NgTemplateOutlet, DownloadHelp, PcOwner],
  templateUrl: './connect-steps.html',
  styleUrl: './connect-steps.css',
})
export class ConnectSteps {
  readonly phase = input.required<ConnectPhase>();
  readonly offer = input.required<InstallerOffer>();
  readonly browser = input.required<BrowserName>();
  /** O computador que a pessoa aprovou aqui ou confirmou. */
  readonly pc = input<ApprovedPc | null>(null);
  readonly signedIn = input(false);
  /** A conta aberta pode aprovar daqui, com o código. */
  readonly approver = input(false);
  /** A página vê os computadores da conta: sem isso, a pessoa diz que aprovou. */
  readonly canWatch = input(false);
  /** A vigia está perguntando agora: só então a espera se mexe. */
  readonly searching = input(false);

  readonly next = output<void>();
  readonly approve = output<void>();
  readonly switchAccount = output<void>();
}
