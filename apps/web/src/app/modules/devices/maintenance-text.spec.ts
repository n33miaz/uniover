import { ApiProblem, STEP_UP_CODE, STEP_UP_PROBLEM } from '../../core/auth/api-problem';
import {
  maintenanceErrorText,
  maintenanceQuestion,
  maintenanceSentText,
  outdatedText,
  restartLabel,
  revokeErrorText,
  revokeLabel,
  revokeQuestion,
  rollbackLabel,
  updateLabel,
  viewLogLabel,
} from './maintenance-text';

const NAME = 'PC da Sala';
const agent = { name: NAME };

describe('maintenance labels', () => {
  it('names the computer on every button', () => {
    expect(viewLogLabel(agent)).toBe(`Ver registro de ${NAME}`);
    expect(updateLabel(agent)).toBe(`Atualizar agora: ${NAME}`);
    expect(restartLabel(agent)).toBe(`Reiniciar o programa de ${NAME}`);
    expect(rollbackLabel(agent)).toBe(`Voltar para a versão anterior de ${NAME}`);
    expect(revokeLabel(agent)).toBe(`Tirar o acesso de ${NAME}`);
  });

  it('asks one question per requested action', () => {
    expect(maintenanceQuestion(agent, 'update')).toBe(
      `Atualizar o programa de ${NAME} agora? Se houver versão nova, ele reinicia sozinho em até 15 segundos.`,
    );
    expect(maintenanceQuestion(agent, 'restart')).toBe(
      `Reiniciar o programa de ${NAME}? Ele sai do ar por alguns segundos e volta sozinho.`,
    );
    expect(maintenanceQuestion(agent, 'rollback')).toBe(
      `Voltar o programa de ${NAME} para a versão anterior? A versão de agora não será usada de novo e ele reinicia sozinho em até 15 segundos.`,
    );
  });

  it('asks the revoke question naming the computer', () => {
    expect(revokeQuestion(agent)).toBe(
      `Tirar o acesso de ${NAME}? Ele para de receber comandos na hora.`,
    );
  });
});

describe('maintenanceSentText', () => {
  it('says what happens next for each action', () => {
    expect(maintenanceSentText('update')).toBe(
      'Pedido de atualização enviado. Se houver versão nova, o programa reinicia sozinho em até 15 segundos.',
    );
    expect(maintenanceSentText('rollback')).toBe(
      'Pedido enviado. O programa volta para a versão anterior e reinicia sozinho em até 15 segundos.',
    );
    expect(maintenanceSentText('restart')).toBe(
      'Pedido de reinício enviado. O programa volta sozinho em alguns segundos.',
    );
  });
});

describe('maintenanceErrorText', () => {
  it('says nothing was done when the passkey was not confirmed', () => {
    expect(maintenanceErrorText(new ApiProblem(403, STEP_UP_PROBLEM, 'Step-up required.'))).toBe(
      'A ação não foi confirmada com a passkey. Nada foi feito.',
    );
  });

  it('recognizes the refusal by code even when the type is generic', () => {
    expect(maintenanceErrorText(new ApiProblem(403, 'forbidden', 'No.', STEP_UP_CODE))).toBe(
      'A ação não foi confirmada com a passkey. Nada foi feito.',
    );
  });

  it('blames the connection when nothing answered', () => {
    expect(maintenanceErrorText(new ApiProblem(0, 'network', 'Sem resposta.'))).toBe(
      'Sem conexão. Tente de novo.',
    );
  });

  it('explains an agent too old for the request', () => {
    expect(maintenanceErrorText(new ApiProblem(400, 'agent-outdated', 'Old.'))).toBe(
      outdatedText(),
    );
  });

  it('explains a computer that kept no previous version', () => {
    expect(maintenanceErrorText(new ApiProblem(409, 'no-previous-version', 'None.'))).toBe(
      'Este computador não guardou uma versão anterior para voltar.',
    );
  });

  it('explains a disconnected computer and one that did not answer in time', () => {
    expect(maintenanceErrorText(new ApiProblem(409, 'agent-offline', 'Offline.'))).toBe(
      'O computador está desconectado. Ligue o PC e tente de novo.',
    );
    expect(maintenanceErrorText(new ApiProblem(504, 'agent-timeout', 'Slow.'))).toBe(
      'O computador não respondeu a tempo. Tente de novo.',
    );
  });

  it('asks for patience when the requests piled up', () => {
    expect(maintenanceErrorText(new ApiProblem(429, 'rate-limited', 'Too many.'))).toBe(
      'Muitos pedidos seguidos. Espere um pouco e tente de novo.',
    );
  });

  it('keeps the neutral text for a refusal it does not know', () => {
    expect(maintenanceErrorText(new ApiProblem(403, 'forbidden', 'No.'))).toBe(
      'Não foi possível fazer isso agora. Tente de novo.',
    );
    expect(maintenanceErrorText(new Error('boom'))).toBe(
      'Não foi possível fazer isso agora. Tente de novo.',
    );
  });
});

describe('revokeErrorText', () => {
  it('blames the connection only when nothing answered', () => {
    expect(revokeErrorText(new ApiProblem(0, 'network', 'Sem resposta.'))).toBe(
      'Sem conexão. Tente de novo.',
    );
    expect(revokeErrorText(new ApiProblem(500, 'server-error', 'Broke.'))).toBe(
      'Não foi possível tirar o acesso agora. Tente de novo.',
    );
    expect(revokeErrorText(new Error('boom'))).toBe(
      'Não foi possível tirar o acesso agora. Tente de novo.',
    );
  });
});
