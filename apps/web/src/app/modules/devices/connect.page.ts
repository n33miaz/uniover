import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthLayout } from '../../core/auth/auth-layout';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { CONNECTOR_URL, isPhone, isWindowsPc } from './windows-pc';

/** Caminho desta página, para o endereço que a pessoa leva do celular (ou de outro computador) ao PC. */
const PAGE_PATH = '/conectar';

/**
 * Página pública `/conectar`: quem está no PC (inclusive sem conta) baixa o conector e vê os três passos, com os botões
 * exatos que o navegador e o Windows mostram ao abrir um arquivo .cmd e ao pedir permissão de administrador. Uma ação
 * principal (baixar); o que o programa faz e por que é seguro ficam a um toque, recolhidos. Fica fora da casca e sem
 * guarda de login. Quem já entrou vê com qual conta está; quem não entrou pode entrar (e volta aqui) ou seguir sem
 * conta e usar o QR que o conector mostra, lido pelo celular de quem administra. Fora do Windows explica que o
 * programa vai no computador com Windows e mostra o endereço desta página para abrir lá.
 */
@Component({
  selector: 'app-connect-page',
  imports: [AuthLayout, RouterLink],
  templateUrl: './connect.page.html',
  styleUrl: './connect.page.css',
})
export class ConnectPage {
  protected readonly connectorUrl = CONNECTOR_URL;
  protected readonly windowsPc = isWindowsPc(navigator);
  protected readonly phone = isPhone(navigator);
  /** O endereço mostrado (sem o esquema, mais curto de digitar) e o copiado (completo). */
  protected readonly address = `${location.host}${PAGE_PATH}`;
  private readonly fullAddress = `${location.origin}${PAGE_PATH}`;
  protected readonly canCopy = typeof navigator.clipboard?.writeText === 'function';
  protected readonly copied = signal(false);

  private readonly session = inject(SessionState);
  /** Há conta aberta (também a sessão ainda por confirmar, sem rede): a página mostra quem é em vez de pedir a entrada. */
  protected readonly signedIn = computed(
    () => this.session.status() === 'authenticated' || this.session.status() === 'pending',
  );
  protected readonly accountName = computed(() => this.session.user()?.displayName ?? null);

  constructor() {
    // Só descobre se há sessão (renovando o cookie); nunca leva a outra tela, porque a página é pública.
    void inject(AuthService).init();
  }

  /** Copia o endereço desta página; recusado pelo navegador, o endereço continua à vista para digitar. */
  protected async copyAddress(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.fullAddress);
      this.copied.set(true);
    } catch {
      this.copied.set(false);
    }
  }
}
