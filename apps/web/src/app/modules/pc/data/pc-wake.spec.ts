import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PcWakeApi } from './pc-wake';

const DESK = { id: 'pc-desk', name: 'Desk' };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };
const WAKE_URL = '/api/v1/devices/agents/pc-desk/wake';

function refusal(kind: string, agentError?: string) {
  return { type: `https://uniover.test/problems/${kind}`, ...(agentError ? { agentError } : {}) };
}

describe('PcWakeApi', () => {
  let api: PcWakeApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcWakeApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('asks the connected PC to wake the other one, and only says that the request left', async () => {
    const answer = api.wake(DESK, NOTEBOOK);
    const sent = http.expectOne(WAKE_URL);
    expect(sent.request.method).toBe('POST');
    expect(sent.request.body).toEqual({ helperId: 'pc-notebook' });
    sent.flush(null, { status: 204, statusText: 'No Content' });
    const outcome = await answer;
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('Pedido enviado. Se Desk ligar, aparece aqui');
  });

  it.each([
    [409, refusal('already-online'), 'Desk já está ligado.'],
    [409, refusal('wake-address-missing'), 'Desk ainda não informou como ser ligado pela rede.'],
    [409, refusal('wake-other-account'), 'Os dois PCs precisam ser da mesma conta.'],
    [409, refusal('agent-outdated'), 'Notebook não pode ligar outro PC'],
    [503, refusal('agent-offline'), 'Notebook não está mais conectado.'],
    [504, refusal('agent-timeout'), 'Notebook não respondeu a tempo.'],
    [502, refusal('command-failed', 'no_local_network'), 'Notebook não conseguiu enviar o pedido.'],
    [502, refusal('command-failed', 'wake_rate_limited'), 'Muitos pedidos na última hora.'],
    [429, refusal('rate-limited'), 'Muitos pedidos na última hora.'],
    [401, null, 'Sua sessão expirou.'],
    [403, refusal('forbidden'), 'Só o administrador pode ligar um PC por aqui.'],
    [404, null, 'Um dos dois PCs não está mais na sua conta.'],
  ])('explains the refusal %i %o', async (status, body, text) => {
    const answer = api.wake(DESK, NOTEBOOK);
    http.expectOne(WAKE_URL).flush(body, { status, statusText: 'Refused' });
    const outcome = await answer;
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain(text);
  });

  it('explains a request that never reached the server', async () => {
    const answer = api.wake(DESK, NOTEBOOK);
    http.expectOne(WAKE_URL).error(new ProgressEvent('error'));
    expect(await answer).toEqual({ ok: false, message: 'Sem conexão com o servidor.' });
  });
});
