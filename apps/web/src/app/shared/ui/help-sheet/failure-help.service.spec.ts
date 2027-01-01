import { TestBed } from '@angular/core/testing';
import { FAILURE_HELP } from './failure-help';
import { FailureHelpService } from './failure-help.service';

describe('FailureHelpService', () => {
  let help: FailureHelpService;

  beforeEach(() => {
    help = TestBed.inject(FailureHelpService);
  });

  it('shows nothing until an action fails', () => {
    expect(help.view()).toBeNull();
  });

  it('resolves the text of the cause when it opens', () => {
    help.open({ kind: 'network' });
    expect(help.view()).toEqual({
      key: 1,
      help: FAILURE_HELP.network,
      canRetry: false,
      ended: false,
    });
  });

  it('keeps the exact text of the failure and the title of the cause', () => {
    help.open({ kind: 'pc-off', detail: 'O computador que controla a TV está desligado.' });
    expect(help.view()?.help.title).toBe('PC Desligado');
    expect(help.view()?.help.message).toBe('O computador que controla a TV está desligado.');
  });

  it('offers "Tentar de Novo" only when the caller knows how to repeat the action', () => {
    help.open({ kind: 'timeout' });
    expect(help.view()?.canRetry).toBe(false);
    help.open({ kind: 'timeout', retry: () => undefined });
    expect(help.view()?.canRetry).toBe(true);
  });

  it('one failure at a time: a new one replaces the one on screen', () => {
    help.open({ kind: 'network' });
    help.open({ kind: 'forbidden' });
    expect(help.view()?.help).toEqual(FAILURE_HELP.forbidden);
  });

  it('opening the very same request again counts as a new failure', () => {
    const request = { kind: 'timeout' as const, retry: () => undefined };
    help.open(request);
    const first = help.view()?.key;
    help.open(request);
    expect(help.view()?.key).not.toBe(first);
  });

  it('a close or retry that carries an old key does not touch the new failure', () => {
    const retryOld = vi.fn();
    const retryNew = vi.fn();
    help.open({ kind: 'timeout', retry: retryOld });
    const old = help.view()!.key;
    help.open({ kind: 'network', retry: retryNew });
    help.close(old);
    help.retry(old);
    expect(help.view()?.help).toEqual(FAILURE_HELP.network);
    expect(retryOld).not.toHaveBeenCalled();
    expect(retryNew).not.toHaveBeenCalled();
    help.retry(help.view()!.key);
    expect(retryNew).toHaveBeenCalledTimes(1);
  });

  it('keeps the first opener while a new failure replaces the sheet on screen', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    help.open({ kind: 'network' });
    expect(help.opener).toBe(button);
    document.body.focus();
    help.open({ kind: 'forbidden' });
    expect(help.opener).toBe(button);
    button.remove();
  });

  it('closing forgets the failure and repeats nothing', () => {
    const retry = vi.fn();
    help.open({ kind: 'timeout', retry });
    help.close();
    expect(help.view()).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });

  it('retrying closes the sheet first and then repeats the action', () => {
    let viewDuringRetry: unknown = 'not called';
    help.open({ kind: 'timeout', retry: () => (viewDuringRetry = help.view()) });
    help.retry();
    // A folha já saiu quando a ação roda: uma nova falha da mesma ação abre a folha de novo, em vez de ficar
    // escondida atrás da que estava na tela.
    expect(viewDuringRetry).toBeNull();
    expect(help.view()).toBeNull();
  });

  it('retrying without a retry action just closes', () => {
    help.open({ kind: 'unknown' });
    expect(() => help.retry()).not.toThrow();
    expect(help.view()).toBeNull();
  });

  it('lets go of the opener once the sheet leaves, by close or by retry', () => {
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    help.open({ kind: 'timeout' });
    expect(help.opener).toBe(button);
    help.close();
    expect(help.opener).toBeNull();

    let openerDuringRetry: unknown = 'not called';
    help.open({ kind: 'timeout', retry: () => (openerDuringRetry = help.opener) });
    help.retry();
    expect(openerDuringRetry).toBeNull();
    expect(help.opener).toBeNull();
    button.remove();
  });
});
