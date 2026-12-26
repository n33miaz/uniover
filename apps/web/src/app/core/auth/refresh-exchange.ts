import { Injectable, inject } from '@angular/core';
import { ApiProblem } from './api-problem';
import { AuthApi, RefreshRecovery, TokenResponse } from './auth-api';
import { DEVICE_KEYS, recoveryMessage } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Troca do cookie de refresh por um token de acesso. Não guarda sessão nem agenda repetições: isso é do `AuthService`. */
@Injectable({ providedIn: 'root' })
export class RefreshExchange {
  private readonly api = inject(AuthApi);
  private readonly deviceKeys = inject(DEVICE_KEYS);
  private readonly marker = inject(REFRESH_MARKER);

  /**
   * Um refresh. Há dois caminhos, escolhidos pela marca de "não sei qual cookie o navegador guarda" (`RefreshMarker`):
   * - comum: gira o cookie. Sem resposta (rede, página suspensa), o servidor pode ter girado e o cookie novo se perdeu:
   *   a marca fica de pé e nenhuma repetição usa mais o mesmo cookie como um refresh comum. Com resposta, ela ainda vale
   *   até o navegador ter gravado o cookie novo;
   * - recuperação (marca de pé: nesta página, em outra aba ou antes de a página ser descartada ou o app morrer): em vez de apresentar um
   *   cookie que talvez já tenha girado, pede um desafio à API, assina com a chave do aparelho e só então renova.
   * Sem chave no aparelho a recuperação cai no refresh comum: a um token já girado a API responde 409, pedindo a prova, e só
   * encerra a sessão depois do limite de pedidos (ou no primeiro, se a sessão nunca registrou uma chave). Se o
   * armazenamento da chave falhou, o desafio diz se ela é mesmo precisa: sendo, a sessão fica "a confirmar" até ele voltar.
   * Nada aqui repete em laço: cada 409 tem uma repetição curta, e o resto fica com a repetição agendada de quem chamou.
   */
  refreshOnce(conflictRetryMs: number): Promise<TokenResponse> {
    return this.marker.isSet() ? this.recover() : this.plainRefresh(conflictRetryMs);
  }

  private async plainRefresh(conflictRetryMs: number): Promise<TokenResponse> {
    try {
      return await this.rotate();
    } catch (error) {
      if (!(
        error instanceof ApiProblem &&
        error.status === 409 &&
        error.kind === 'refresh-conflict'
      ))
        throw error;
      // Duas abas giraram o cookie juntas: o cookie novo já deve estar no navegador. A página pode ter sido suspensa nesta
      // espera, então a repetição pergunta antes de reapresentar o cookie.
      await sleep(conflictRetryMs);
      return this.recover();
    }
  }

  private async recover(canAskAgain = true): Promise<TokenResponse> {
    // Armazenamento que falhou não é aparelho sem chave: segue até saber se ela é precisa.
    const mayHaveKey = await this.deviceKeys.hasKey().catch(() => true);
    if (!mayHaveKey) return this.rotate();

    const challenge = await this.settled(this.api.refreshChallenge());
    if (!challenge.challenge || !challenge.familyId) {
      // O token não girou (o pedido nem chegou ao servidor): um refresh comum basta.
      return this.rotate();
    }
    const message = recoveryMessage(challenge.familyId, challenge.challenge);
    // Se a chave não pôde ser lida, `sign` rejeita e nada é enviado: o cookie já girou, e sem prova cada envio gastaria um
    // dos 409 que a API dá antes de encerrar a sessão.
    const proof = message ? await this.deviceKeys.sign(message) : null;
    try {
      return await this.rotate(proof ? { challenge: challenge.challenge, proof } : undefined);
    } catch (error) {
      // O desafio venceu com a página suspensa: a API não encerra a sessão, pede outro.
      if (canAskAgain && error instanceof ApiProblem && error.status === 409)
        return this.recover(false);
      throw error;
    }
  }

  /** Um pedido que troca o cookie: a marca fica "em voo" antes dele e passa a "recente" quando a resposta chega. */
  private async rotate(...recovery: [RefreshRecovery?]): Promise<TokenResponse> {
    this.marker.set();
    const call = this.api.refresh(...recovery);
    const tokens = await this.settled(call);
    this.marker.settle();
    return tokens;
  }

  /**
   * Só uma resposta definitiva do servidor muda a marca: o 200 do refresh (`rotate`) e o 401 (a sessão acabou). Rede,
   * 409, 429 e 5xx a deixam como está: a próxima tentativa continua pela recuperação.
   */
  private async settled<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      if (error instanceof ApiProblem && error.status === 401) this.marker.clear();
      throw error;
    }
  }
}
