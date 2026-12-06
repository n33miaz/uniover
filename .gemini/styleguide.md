# Guia de revisão

As regras do projeto estão no `README.md`, no `SECURITY.md`, no `DESIGN.md` e nas decisões em `adr/`. Este guia só define as prioridades da revisão.

## Prioridades

1. Segurança: falhas de autenticação e autorização, segredo ou token em log, resposta ou query string, e falta de limite de taxa.
2. Comandos enviados a aparelhos da casa: alvo certo, usuário certo e registro de auditoria.
3. Correção de bug vem com teste de regressão que falha sem a correção.
4. Fronteiras de módulo: um módulo fala com outro só pela API pública `*.Contracts` ou por eventos de integração.

## Áreas sensíveis

- `apps/api/src/Modules/Identity/**`: hash de senha forte, token de acesso curto, refresh token rotativo em cookie HttpOnly, Secure e SameSite=Strict, família de tokens revogada no reuso. Aponte rota sem política, token em query string e falta de limite de taxa no login e no refresh.
- `apps/api/src/Modules/Devices/**`: o alvo do comando é validado no servidor; convidado nunca comanda o PC de outra pessoa. Todo comando tem limite de taxa e auditoria (quem, origem, alvo, resultado).
- `apps/api/src/Modules/**/Persistence/Migrations/**`: migração aplicada é imutável; correção vai em migração nova. Um schema e uma tabela de histórico por módulo, sem chave estrangeira, join ou view entre schemas.
- `contracts/**`: fonte da verdade entre linguagens. Mensagens do agente são versionadas (`*.v1`); mudança incompatível vira versão nova e as duas continuam disponíveis.
- `apps/agent/**`: roda em PCs Windows da casa. Aponte exclusão de arquivo fora da pasta do agente, desligamento forçado, segredo em log, mensagem executada sem validação de schema e porta de entrada aberta.
- `apps/web/**`: todo texto de tela por `$localize`, tipos de contrato gerados nas chamadas HTTP, rótulos acessíveis, contraste e foco visível.
- `**/*.md`: texto público descreve o assunto e o resultado, sem histórico de processo interno, códigos de planejamento, dados pessoais nem caminhos da máquina local.

## Comentários

Aponte defeitos com um cenário concreto de falha (entrada, estado, resultado errado). Não repita preferências de formatação que os linters e o CI já cobram.
