import { Component, computed, inject, input } from '@angular/core';
import { SessionState } from '../../core/session/session-state';

/**
 * "Quem Vê o Quê": who will see or manage the account, in the page that creates it or that enters a family. Each sentence says
 * what the API does today: the use, the trail and the pause of a person (ADR 0051), the computer that the person connected
 * (`ListAgents`, `RevokeAgent`, `RemoteCare`), which nobody else reaches without a share (`PcAgentResolver`), and the people of
 * a family (ADR 0058). It is born closed over the form of an account, whose button has to stay in the first view of a small phone.
 */
@Component({
  selector: 'app-family-enter-who',
  template: `
    <details [open]="family()">
      <summary><h2 i18n="@@family.who.title">Quem Vê o Quê</h2></summary>
      @if (family()) {
        <p i18n="@@family.who.family">
          A família vê o seu nome, e quem convidou pode mudar ou tirar o seu acesso.
        </p>
        <p i18n="@@family.who.activity">
          Quem convidou vê o tempo de uso e o que você faz nas TVs e PCs que compartilhar com você.
        </p>
      }
      @if (managed()) {
        <p i18n="@@family.who.use">
          Quem administra vê o seu uso e as suas atividades, e pode limitar o tempo de TV e PC,
          pausar ou remover a conta. Você vê o seu uso em Perfil.
        </p>
        <p i18n="@@family.who.computer">
          De um computador seu, o administrador vê se está ligado e o registro técnico do programa
          (horários, erros e comandos). Pode ligar o computador, reiniciar ou atualizar o programa e
          remover a conexão. Sem você compartilhar, não vê a tela, os arquivos nem o que você
          digita.
        </p>
      }
    </details>
  `,
  styles: `
    :host {
      display: block;
      margin-block: calc(-1 * var(--space-2)) var(--space-2);
    }
    details[open] {
      padding-bottom: var(--space-2);
    }
    summary {
      display: flex;
      align-items: center;
      min-height: var(--tap);
      cursor: pointer;
      list-style: none;
    }
    summary::-webkit-details-marker {
      display: none;
    }
    summary::after {
      flex: none;
      width: 8px;
      height: 8px;
      margin-inline: auto var(--space-1);
      border: solid var(--a-ink3);
      border-width: 0 2px 2px 0;
      content: '';
      transform: translateY(-2px) rotate(45deg);
    }
    [open] > summary::after {
      transform: translateY(2px) rotate(-135deg);
    }
    h2 {
      margin: 0;
      font-size: var(--fs-small);
      font-weight: 650;
    }
    p {
      margin: 0 0 var(--space-2);
      color: var(--a-ink2);
      font-size: var(--fs-small);
      line-height: 1.4;
      text-wrap: pretty;
    }
    p:last-child {
      margin-bottom: 0;
    }
  `,
})
export class FamilyEnterWho {
  private readonly session = inject(SessionState);

  /** The link is of a family, and not the one that only creates an account. */
  readonly family = input(false);
  /** Nobody manages the account of the administrator. */
  protected readonly managed = computed(
    () => this.session.user()?.role !== 'owner' || !this.family(),
  );
}
