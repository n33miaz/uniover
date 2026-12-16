import { HttpErrorResponse } from '@angular/common/http';
import { knownIconSource } from '../ui/app-icon-source';
import { describeFailure } from './tv-errors';

describe('Samsung: texto e ícones', () => {
  const messageOf = (agentError: string) =>
    describeFailure(new HttpErrorResponse({ status: 502, error: { status: 502, agentError } }))
      .message;

  it('diz por que o texto não chegou à TV', () => {
    expect(messageOf('text_field_closed')).toContain('Abra um campo de texto');
    expect(messageOf('text_unconfirmed')).toContain('não confirmou o texto');
  });

  it('tem ícone local para os apps que o agente procura pelo código', () => {
    for (const id of ['3201908019041', '3201611010983', '3202010022079']) {
      expect(knownIconSource(`samsung.app.id${id}`)).toMatch(/^\/tv\/app-icons\/.+\.svg$/);
    }
  });
});
