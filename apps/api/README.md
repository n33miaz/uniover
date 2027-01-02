# UniOver.Api

API modular em .NET 10 (monólito modular). Regras e motivos em [`adr/0002`](../../adr/0002-monolito-modular.md) e [`adr/0003`](../../adr/0003-fatias-verticais-e-portas.md).

## Comandos

```
dotnet build UniOver.slnx -warnaserror
dotnet test --solution UniOver.slnx
dotnet run --project src/UniOver.Host          # respeita a variável PORT quando existe
```

## Criar um módulo novo

1. Copie `src/Modules/Tv` (os dois projetos: `UniOver.Modules.<M>` e `UniOver.Modules.<M>.Contracts`).
2. Exponha `Add<M>Module` e `Map<M>Endpoints`; rotas em `/api/v1/<m>`; configuração em `Modules:<M>`.
3. Referencie só `*.Contracts` de outros módulos, `UniOver.SharedKernel` e `UniOver.BuildingBlocks.*`.
4. Registre no `Program.cs` do Host, no `UniOver.slnx` e como referência dos projetos de teste de arquitetura.
   Os testes de arquitetura descobrem o módulo pelo nome `UniOver.Modules.*`; não é preciso editá-los.
5. Linha nova na tabela de módulos da arquitetura exige ADR antes.

## Build e testes

Rode tudo a partir de `apps/api`: o `global.json` com o runner de testes mora aqui, e a partir da raiz do
repositório o `dotnet test` cai no modo antigo e recusa.

Se o canal do `dotnet test` for bloqueado, execute a DLL de teste diretamente com `dotnet <projeto>.Tests.dll`.

```
dotnet build UniOver.slnx -warnaserror
dotnet test --solution UniOver.slnx
dotnet test --solution UniOver.slnx --filter-namespace "*Messaging*"   # só um assunto
```

Os testes de integração precisam do **Docker** em execução: a fixture sobe um Postgres 18 por Testcontainers,
com os papéis reais (dono das migrations e papel da aplicação) e um banco isolado por teste. Sem Docker, essa
suíte não roda.

## Recuperação de conta e autenticador

- `Modules__Identity__TotpKey`: chave aleatória de **32 bytes em base64**, guardada como segredo no ambiente da API.
  Sem ela, o cadastro do autenticador fica indisponível. Preserve a mesma chave entre deploys; perdê-la impede
  validar os autenticadores já cadastrados.
- `Modules__Identity__RecoveryEmail__Enabled=true` ativa o envio de links de redefinição (padrão `false`). Ligue por
  último, com o provedor já configurado, e confira em seguida: ver "Ligar e conferir o envio". A página de recuperação
  consulta a disponibilidade e não oferece envio enquanto o recurso estiver desligado.
- `Modules__Identity__RecoveryEmail__Provider`: `Gmail` para envio pela Gmail API por HTTPS, ou `Resend` (padrão).
  O valor vem só da configuração. SMTP não funciona no Render Free.
- Para `Gmail`: `Modules__Identity__RecoveryEmail__GmailClientId`, `Modules__Identity__RecoveryEmail__GmailClientSecret`
  e `Modules__Identity__RecoveryEmail__GmailRefreshToken`, os dois últimos como segredos. O escopo é somente
  `https://www.googleapis.com/auth/gmail.send`.
- Para `Resend`: `Modules__Identity__RecoveryEmail__ApiKey` como segredo, e o domínio do remetente verificado.
- `Modules__Identity__RecoveryEmail__From`: no Gmail, o endereço exato da conta que concedeu acesso, sem nome de
  exibição; no Resend, um remetente do domínio verificado, por exemplo `UniOver <conta@dominio.example>`.
- `Modules__Identity__RecoveryEmail__AppBaseUrl`: origem HTTPS pública do aplicativo, sem caminho, consulta ou
  fragmento; o link acrescenta `/redefinir-senha#token=...`.

A resposta ao pedido de recuperação é sempre neutra, inclusive para endereço desconhecido. O link vence em
20 minutos e só pode ser usado uma vez. Falhas do provedor aparecem no log só como código de status ou código
OAuth; endereço, link e credenciais nunca são registrados.

### Ligar e conferir o envio

1. Escolha o provedor: o **Gmail** não precisa de domínio; o **Resend** precisa de um domínio verificado. Siga a seção
   dele abaixo.
2. Grave os nomes no painel do host, nunca no repositório. Todos começam com `Modules__Identity__RecoveryEmail__`:

   | Nome                | Gmail                           | Resend                          | Segredo |
   | ------------------- | ------------------------------- | ------------------------------- | ------- |
   | `Provider`          | `Gmail`                         | `Resend`                        | não     |
   | `From`              | endereço da conta que autorizou | remetente do domínio verificado | não     |
   | `AppBaseUrl`        | origem HTTPS do aplicativo      | origem HTTPS do aplicativo      | não     |
   | `GmailClientId`     | ID do cliente OAuth             | não usa                         | não     |
   | `GmailClientSecret` | segredo do cliente OAuth        | não usa                         | sim     |
   | `GmailRefreshToken` | token de atualização            | não usa                         | sim     |
   | `ApiKey`            | não usa                         | chave de envio                  | sim     |
   | `Enabled`           | `true`, por último              | `true`, por último              | não     |

3. Reinicie o serviço. Com `Enabled=true` e um valor faltando ou malformado, a API não sobe e o erro cita
   `RecoveryEmail`. Se subiu, o log tem uma linha com o estado: `Recovery e-mail is on, provider Gmail.` ou
   `Recovery e-mail is off.`
4. Confira a chave geral, sem entrar na conta: `GET /api/v1/identity/auth/password/recovery/availability` responde
   `{"enabled":true}`. Isso diz que o envio está ligado, não que o provedor aceita.
5. Prove o envio: o mesmo caminho com `POST`, com a sessão do dono, manda uma mensagem de teste (sem link) para o
   endereço da própria conta do dono e responde `200` com um código fixo. Ainda não há botão no app: com a conta do dono
   aberta, copie o token do cabeçalho `Authorization` de um pedido qualquer, nas ferramentas do navegador.

   ```
   curl -X POST -H "Authorization: Bearer $TOKEN" \
     https://<origem>/api/v1/identity/auth/password/recovery/availability
   ```

   | `result`      | O que aconteceu                                     | O que fazer                                                                 |
   | ------------- | --------------------------------------------------- | --------------------------------------------------------------------------- |
   | `sent`        | O provedor aceitou a mensagem.                      | Confira a caixa de entrada e o spam.                                        |
   | `disabled`    | `Enabled` não está `true`.                          | Volte ao passo 2.                                                           |
   | `refused`     | O provedor respondeu, mas não aceitou.              | Veja no log o código de status ou OAuth; confira credencial, `From` e cota. |
   | `unreachable` | O provedor não respondeu a tempo, ou a rede falhou. | Tente de novo; se continuar, veja a situação do provedor e a saída do host. |

   Outra conta recebe `403`. O limite é o da política `login` (`RateLimiting:login`, 5 por minuto por IP). A resposta
   e o log nunca levam endereço, credencial ou texto do provedor.

### Configurar o envio pelo Resend

1. Crie a conta no Resend e adicione um domínio (ou subdomínio) seu em **Domains**.
2. Crie no DNS do domínio os registros que o painel mostrar e espere a situação **Verified**. Sem domínio verificado, o
   Resend só entrega para o endereço da própria conta: o teste do dono pode passar e as outras pessoas não receberem.
3. Em **API Keys**, crie uma chave só de envio (**Sending access**) restrita a esse domínio. Ela aparece uma vez.
4. Grave os nomes da coluna Resend da tabela acima, `Enabled` por último, e siga a partir do passo 3 de
   "Ligar e conferir o envio".

### Configurar o envio pelo Gmail

1. No Google Cloud Console, crie um projeto (sem faturamento) e ative a **Gmail API**.
2. Em **Google Auth Platform**, configure a tela de consentimento como tipo **Externo**, com o escopo
   `gmail.send` apenas.
3. Em **Clientes**, crie um cliente OAuth do tipo **Aplicativo da Web** e registre como URI de redirecionamento
   `https://developers.google.com/oauthplayground`. Anote o ID e o segredo do cliente.
4. Publique o aplicativo (**Em produção**) antes de gerar o token. Em **Teste**, o token de atualização expira em
   7 dias. Em produção sem verificação, o Google mostra o aviso de aplicativo não verificado; com o próprio dono
   como único usuário, basta aceitá-lo.
5. No OAuth 2.0 Playground, em configurações, marque **Use your own OAuth credentials** com o ID e o segredo,
   autorize `https://www.googleapis.com/auth/gmail.send` com a conta remetente e troque o código por tokens. Copie
   o *refresh token*.
6. Grave os nomes da coluna Gmail da tabela acima, `Enabled` por último, e siga a partir do passo 3 de
   "Ligar e conferir o envio".

Se o log registrar `invalid_grant`, a autorização foi revogada ou venceu: gere outro token de atualização (passo 5)
e troque `GmailRefreshToken`.

Limites, conforme a documentação oficial do Google:

- Token em modo **Teste** com tipo de usuário externo: expira em 7 dias, salvo quando os escopos pedidos são só nome,
  e-mail e perfil, o que não vale para `gmail.send`
  (<https://developers.google.com/identity/protocols/oauth2#expiration>).
- O mesmo trecho lista outras causas de invalidação: sem uso por seis meses, troca de senha da conta Google quando
  o token tem escopo do Gmail, revogação pelo usuário e mais de 100 tokens por conta e cliente.
- Cota da API: `messages.send` custa 100 unidades; o limite é de 6.000 unidades por minuto por usuário, cerca de
  60 envios por minuto; acima disso a API responde `403` ou `429`
  (<https://developers.google.com/workspace/gmail/api/reference/quota>).
- Limite diário de envio de uma conta `@gmail.com`: a página de limites do Gmail cita 500 e-mails por dia e 500
  destinatários por mensagem como gatilho do bloqueio
  (<https://support.google.com/mail/answer/22839>); contas Workspace têm limite próprio. Cada recuperação usa um
  destinatário.

O `Resend` precisa permanecer no plano gratuito para esta instalação.

## Acesso ao PC por outras redes (relay)

Desligado por padrão ([ADR 0060](../../adr/0060-pc-access-from-any-network.md)). Configuração em
`Modules__Devices__RemoteIce__*`:

- `Enabled` (padrão `false`): liga a emissão de credenciais do relay. Sozinho não emite nada: veja a opção seguinte.
- `AcceptEstimatedCeiling` (padrão `false`): confirma que o teto mensal é uma estimativa e que o provedor pode cobrar
  pelo excesso. Com `Enabled=true` e esta opção em `false`, nenhuma credencial é emitida, o pedido responde como
  desligado e a API grava um aviso no log ao iniciar.
- `KeyId` e `ApiToken`: a chave do provedor; `ApiToken` é segredo e fica só no ambiente da API.
- `MonthlyGigabytes` (padrão 900, máximo 950): limita **quantas credenciais** são emitidas em 31 dias, reservando
  12 GB para cada uma. Não limita os bytes: o uso real pode passar desse valor e da franquia gratuita, e o provedor
  pode cobrar por isso.
- `PerAccountPerDay` (padrão 10) e `Concurrent` (padrão 3): credenciais por conta em um dia e válidas ao mesmo tempo.

## Persistência por módulo

- Cada módulo tem o **seu schema** e o **seu `DbContext`** (herda `ModuleDbContext`). Não há `search_path` nem
  chave estrangeira entre schemas.
- O histórico de migrations fica no schema do próprio módulo (`<schema>.__ef_migrations_history`).
- A aplicação roda com um papel **sem DDL**: só DML nas tabelas do módulo, sem acesso ao histórico de migrations.
  O nome do papel vem de `UNIOVER_RUNTIME_ROLE` (padrão `uniover_app`). A primeira migration de cada módulo
  chama `RuntimeRoleGrants.Sql("<schema>")` no `Up` para conceder esses direitos.
- A conexão da aplicação é `ConnectionStrings:Default` (obrigatória fora de Development e Testing).
- `UNIOVER_MIGRATIONS_CONNECTION` é a conexão **direta com o papel dono** e serve **só para migrations** (o
  `dotnet ef` e a esteira). Nunca a coloque no ambiente da aplicação.

Criar uma migration de um módulo (exemplo com o Identity):

```
export UNIOVER_MIGRATIONS_CONNECTION="Host=localhost;Database=uniover;Username=...;Password=..."
dotnet ef migrations add NomeDaMigration \
  --project src/Modules/Identity/UniOver.Modules.Identity \
  --startup-project src/Modules/Identity/UniOver.Modules.Identity \
  --output-dir Persistence/Migrations
```

O módulo precisa ter uma fábrica de design-time (`ModuleDesignTimeFactory<T>`), que lê
`UNIOVER_MIGRATIONS_CONNECTION`. A pasta `Persistence/Migrations` de cada módulo leva um `.editorconfig` com
`generated_code = true`: sem ele a análise recusa o namespace de bloco que o `dotnet ef` gera e o build com
`-warnaserror` falha.

**Recriar uma restrição** (`CHECK` ou chave estrangeira) sem bloquear a leitura. O `dotnet ef` gera
`DropCheckConstraint` + `AddCheckConstraint`, que confere todas as linhas com a tabela sob bloqueio exclusivo.
Troque o par, no `Up`, por duas migrations: a primeira recria com `NOT VALID` (só as gravações novas são
conferidas) e a segunda valida as linhas antigas, o que deixa ler e gravar. O EF faz um commit por migration,
então o bloqueio da primeira já acabou quando a segunda roda.

```csharp
// primeira migration
migrationBuilder.Sql("""
    ALTER TABLE esquema.tabela DROP CONSTRAINT ck_nome;
    ALTER TABLE esquema.tabela ADD CONSTRAINT ck_nome CHECK (...) NOT VALID;
    """);

// segunda migration
migrationBuilder.Sql("ALTER TABLE esquema.tabela VALIDATE CONSTRAINT ck_nome;");
```

Numa migration só também vale, com o `VALIDATE` em um `Sql(..., suppressTransaction: true)` próprio e todo
`DROP` com `IF EXISTS`: o que veio antes fica gravado mesmo se a validação falhar, e o `Up` roda de novo na
tentativa seguinte. Por isso, nesse formato, nada antes do `VALIDATE` pode falhar ao repetir (a checagem só
confere os `DROP`). `MigrationLockRulesTests` cobra a regra de toda migration nova; as anteriores já foram
aplicadas e ficam como estão.

Scripts em `scripts/` (rode a partir de `apps/api`):

- `build-bundles.sh` (ou `build-bundles.ps1`): gera **um migration bundle por módulo** que tenha
  `Persistence/` com a fábrica de design-time, em `artifacts/bundles/<modulo>/efbundle` (autocontido,
  `linux-x64`; a pasta `artifacts/` não é versionada). Para só gerar, `UNIOVER_MIGRATIONS_CONNECTION` não precisa
  apontar para um banco real.
- `migrate-all.sh`: aplica cada bundle em ordem alfabética de módulo, usando
  `UNIOVER_MIGRATIONS_CONNECTION` (obrigatória). É o que a esteira chama.

## Borda web

Tudo isto vive em `UniOver.BuildingBlocks.Web`; o Host só compõe.

- **Erros** saem como `application/problem+json` (ProblemDetails), com `type` em
  `https://uniover.app/problems/<codigo>` e `traceId`. Exceção não tratada, validação e status sem corpo
  (404, 405, 429...) seguem o mesmo formato.
- **Limite de requisições**: políticas nomeadas (`login`, `refresh`, `pairing`, `commands`, `guest-invite`, `profile` e as três
  da entrada pelo QR, `qr-start`, `qr-poll` e `qr-decide`, mais `siri`, das ordens dos Atalhos do iPhone, e `beacon`, da baliza de partida do agente, por IP; `agent-token`, da
  conferência do token pelo agente já pareado, também por IP, com balde próprio para não gastar o do pareamento), com valores padrão ajustáveis em `RateLimiting:<politica>`. Estouro devolve 429 com `Retry-After`. Os módulos
  aplicam a política com `.RequireRateLimiting(...)`.
- **IP real atrás de proxy**: `ForwardedHeaders:Enabled` vem **desligado**; ligue só onde há proxy confiável
  (o limite por IP depende disso).
  Em produção quem liga é a variável de ambiente `ForwardedHeaders__Enabled=true` do serviço no Render (painel; nenhum arquivo
  do repositório a define). `Edge/ProductionClientIpTests` prova o efeito com o Host real em `Production`: o IP auditado e a
  chave do limite são o cliente da cadeia, e `X-Forwarded-For` de um peer fora das redes internas é ignorado. Conferir no painel
  que a variável existe é passo manual depois de cada mudança de hospedagem.
- **Troca de instância sem derrubar o uso** (o Render mantém a antiga atendendo enquanto a nova sobe e a desliga com SIGTERM; ver
  `render.yaml`). No `ApplicationStopping` a API espera até `DrainWaitSeconds` (5) os comandos em curso e fecha os agentes que
  declararam `transport.restart.v1` com o código 4411 `server-restart` ("reconecte já"; os demais seguem com o 1012 do
  desligamento), e passa a recusar sessão nova. Comando que coincide com a queda espera em vez de falhar: o do PC
  (`AgentDelivery.Immediate`) até `ImmediateReconnectWaitSeconds` (5), só se o agente acabou de cair; o da TV até
  `ReconnectGraceSeconds` (25). O comando já enviado espera até `ReplyHoldSeconds` (5) o agente voltar, e o resultado chega por
  `commandId`. O fluxo SSE avisa o navegador com `retry:` (`Sse:RetryMilliseconds`, 1000) e o app reabre em 200 a 500 ms. O
  último sinal gravado do agente só avança (a instância antiga não sobrescreve o da nova). Quem declarou `transport.swap.v1` pode
  abrir a conexão na nova antes de largar a antiga: a que sai recusa com 1012 a candidata cujo `swapFrom` é o id dela, e não dá
  por caído um agente com conexão mais nova no banco (`connected_at`). O aviso (`AgentHub.NotifySwapAsync`) ainda não tem quem o
  dispare. Nos primeiros `StartWindowSeconds` (10) do servidor, o comando para um PC que ainda não falou com ele espera até
  `StartWaitSeconds` (3) antes de responder "fora do ar"; zero em qualquer um dos dois desliga a espera. **Limite conhecido**: um comando
  recebido pela instância nova enquanto o agente ainda está ligado à antiga só chega depois de o agente trocar de instância, e o
  resultado de um comando enviado pela antiga não atravessa para a nova (não há barramento entre instâncias).
- **Teto de corpo**: toda rota aceita no máximo `RequestLimits:MaxBodyBytes` (256 KiB por padrão; o Kestrel aceitaria 28,6 MB).
  Passou, 413 `payload-too-large` sem ler o corpo (declarado no `Content-Length`) ou ao ler (chunked). A rota que precisa de mais
  declara o próprio teto com `RequestSizeLimitAttribute` (a foto de progresso e a importação da TACO).
- **Saúde**: `/health/live` nunca toca no banco (o predicado vazio garante: nenhuma verificação roda) e é a sonda do monitor de
  5 em 5 min e do Render; `/health/version` devolve o commit publicado; `/health/ready` faz `SELECT 1` (resultado guardado por 30 s,
  falha por 5 s, limite de 12 por minuto por IP) e responde só 200 ou 503. **Não aponte um monitor de 5 min para `/health/ready`**:
  manteria o Neon gratuito acordado e estouraria as horas de compute. O passo a passo está no planejamento ("manter no ar").
- **Logs**: formato JSON em produção (`Logging:Console`), com `TraceId` em toda linha escrita durante um pedido. O
  `RequestLoggingMiddleware` escreve uma linha por requisição (método, **rota** e não a URL, status, duração; aviso acima de
  `RequestLogging:SlowMilliseconds`) e devolve o `X-Trace-Id`. Falhas de tarefa de fundo gravam tipo e pilha, nunca a mensagem
  (`ErrorDetail.Stack`), e nenhum `[LoggerMessage]` recebe a exceção inteira (regra em `LoggingRulesTests`).
- **Eventos mortos**: `GET /api/v1/system/dead-letters` (só o dono) junta as `dead_letters` de todos os módulos com outbox (os 50
  mais recentes de cada um e o total), sem o conteúdo do evento; a Saúde do Sistema o mostra. Ir para a fila de mortos também
  grava um log de erro.
- **Cabeçalhos de segurança**: CSP estrita sem `unsafe-inline` e com nonce por requisição (veja
  [`adr/0014`](../../adr/0014-csp-com-nonce.md)), HSTS fora de Development, `nosniff`, Referrer-Policy,
  Permissions-Policy, COOP e `Cache-Control: no-store` em `/api/*`.
- **`index.html`**: entregue pela API, que troca `__CSP_NONCE__` pelo nonce da requisição. Rotas
  desconhecidas sob `/api`, `/health` e `/openapi` dão 404 (não caem no `index.html`).

## Eventos (outbox e inbox)

Em `UniOver.BuildingBlocks.Messaging`.

- **Outbox por schema**: cada módulo que publica eventos guarda as mensagens na tabela `outbox_messages` do
  seu próprio schema, **na mesma transação** da mudança de dados. Registro com `AddModuleOutbox<TContext>` e
  tipos de evento com `AddIntegrationEvent<TEvent>("<nome versionado>")`; no mapeamento do contexto,
  `AddOutbox()`, `AddDeadLetters()` e `AddInbox()`.
- **Retenção do inbox da TV**: a limpeza diária (`AuditPurge`) apaga de `tv.inbox_messages` o que foi aplicado há mais
  de `Modules:Tv:InboxRetentionDays` dias (padrão 37; aceita de 31 a 3650). O prazo precisa passar de qualquer janela de
  reentrega: um evento reenfileirado à mão depois dele seria aplicado de novo.
- **Despachante sem consulta periódica curta**: ele acorda por sinal (a gravação de uma mensagem avisa), por
  retry já agendado e por um único relógio de reserva de `Messaging:IdlePollSeconds` (padrão 21600 s, ou
  seja, 6 h; o mínimo aceito é 60 s). Isso é deliberado: o banco do plano grátis só dorme se ficar sem
  consultas, e uma consulta a cada poucos segundos o manteria acordado o mês inteiro. Fila vazia significa
  nenhuma consulta.
- **Os outros serviços em segundo plano seguem a mesma regra** (API parada = nenhuma consulta): o desligamento
  agendado dorme até a hora do próximo pedido (sinal ao criar, mudar ou cancelar; teto
  `Modules:Tv:PowerOffReserveMinutes`, padrão 360); as quedas de agente são decididas em memória (o laço agenda a
  verificação para o último sinal mais o limite e só consulta o banco nesse instante, na partida, quando o
  agente volta ou é revogado; teto `Modules:Devices:OutageReserveMinutes`, padrão 360); o último sinal
  (`last_seen_at`) só é gravado ao conectar, ao desconectar e quando o hello traz algo novo, nunca por batimento
  (o "visto agora" de quem está conectado vem da memória); a limpeza dos diagnósticos e da telemetria entra
  na limpeza diária (`AuditPurge`).
  - Os prazos ficam em memória como instantes do relógio de parede, e o sono é em passos de no máximo 1 min que
    reconferem o relógio sem consultar o banco (um ajuste do relógio é notado em até 1 min); o banco só é
    consultado ao chegar a hora, ao receber o sinal, na partida e na reserva.
  - A queda de um agente nunca vale antes de `início deste processo + limite`: a instância que acabou de subir não
    abre queda de quem ainda não teve tempo de reconectar nela. Ao receber o SIGTERM do deploy, a instância que sai
    grava "visto agora" de todos os agentes conectados a ela.
  - A primeira rodada do desligamento agendado é na partida (acha o pedido que ficou pendente quando uma instância
    parou) e, nos 10 primeiros minutos, repete a cada 60 s (`PowerOffStartupPollSeconds`), o que cobre a
    sobreposição do deploy. Em produção roda uma instância; com duas instâncias fixas, um pedido criado numa
    delas só seria visto pela outra na reserva de 6 h (e passaria de 10 min de atraso), então esse desenho
    pressupõe uma instância.
  - O ritmo dos pedidos ao Economize (a chave aceita 60 por minuto) também é contado só na memória do processo
    (`EconomizeThrottle`, no módulo Shopping) e pressupõe uma instância: na sobreposição do deploy as duas podem somar
    até o dobro por um instante, e o 429 do Economize é tentado de novo no `Retry-After`. Com instâncias fixas a
    mais, o limitador precisa ser distribuído.
  - Limitação aceita: com o batimento fora do banco, quem lê o resumo persistido (a lista de computadores) numa
    instância que não tem o WebSocket do agente (só na sobreposição do deploy) vê "visto há" desde a última
    conexão ou hello, não desde o último batimento. A instância que tem a conexão mostra o instante real.
- Falhas fazem retry com backoff crescente; ao passar de `Messaging:MaxAttempts` a mensagem vai para
  `dead_letters`.
- **Inbox idempotente**: o consumidor herda `IdempotentEventHandler<TContext, TEvent>`, que registra o par
  evento + consumidor no inbox na mesma gravação do efeito. Reentrega do mesmo evento é reconhecida e não
  reaplica nada.

## Autenticação

Módulo Identity, com a composição de autenticação em `UniOver.BuildingBlocks.Web/Authentication`.

- **JWT de acesso curto** (`Modules:Identity:AccessMinutes`, padrão 10 min) mais **refresh em cookie**
  `HttpOnly`, `Secure`, `SameSite=Strict`, restrito ao caminho `/api/v1/identity/auth`, com rotação a cada uso
  e detecção de reuso.
- **Política padrão "autenticado"**: todo endpoint real exige login. Rotas públicas são marcadas
  explicitamente com `.AllowAnonymous()` (hoje, entre outras: `login`, `refresh`, entrada pelo QR, recuperação de
  senha, aceite de convite de convidado e `info` do Identity; início e consulta do pareamento e a baliza do agente
  em Devices; `info` e a ordem do Siri no Tv; health e OpenAPI em Development). Esqueceu de marcar, a rota fica
  fechada.
- **Sem cadastro aberto**: não existe endpoint de registro. A conta do dono é criada na partida a partir de
  `UNIOVER_OWNER_EMAIL` e `UNIOVER_OWNER_PASSWORD`, em segundo plano e sem derrubar a partida se o banco ainda
  não estiver pronto. Depois da primeira criação, remova a senha do ambiente.
- **Chave de assinatura**: `Modules:Identity:Jwt:SigningKey` (e `PreviousSigningKey` durante uma troca de
  chave). Fora de Development e Testing, sem chave válida o login recusa assinar (erro 500, explicado no log).
  Nunca versione a chave: ela vem do ambiente.

## Auditoria

Quem fez o quê, quando, de onde (IP e aparelho) e com que resultado. Só o administrador lê.

- **Cada módulo é dono da sua tabela** (`identity.login_audit`, `devices.pairing_audit`, `tv.command_audit`) e a expõe pela
  porta de leitura `IAuditSource` (`UniOver.SharedKernel.Audit`), que devolve o formato comum `AuditRecord`. O
  módulo registra a sua fonte no contêiner (`AddScoped<IAuditSource, ...>`); o Identity junta todas as registradas em
  `GET /api/v1/identity/audit` (filtros por pessoa, módulo, ação, resultado e período; paginação por cursor composto
  `(instante, fonte, id)`), `GET /api/v1/identity/audit/sources` (módulos, prazos e ações, para montar os filtros) e
  `GET /api/v1/identity/audit/export` (CSV da consulta, no máximo 5000 linhas; a exportação também fica registrada).
  A resposta traz o nome de exibição atual da conta e o id, nunca o e-mail, e nunca o conteúdo de um texto digitado na TV.
- **Só inclusão no banco.** O papel da aplicação não tem `UPDATE`, `DELETE` nem `TRUNCATE` nessas tabelas. A lista vive em
  `AppendOnlyTables` e o `RuntimeRoleGrants.Sql("<schema>")` (que toda migration de tabela chama) aplica a exceção
  **depois** dos `GRANT`, então nenhuma migration futura devolve o `DELETE`. Tabela de auditoria nova entra na lista; um
  teste falha se existir tabela com "audit" no nome fora dela. Um direito HERDADO de outro papel (o provedor do banco pode
  colocar o papel num grupo) não se desfaz com `REVOKE`: por isso o serviço de retenção confere no catálogo, a cada rodada,
  se o papel ainda escreve nessas tabelas e avisa no log.
- **Retenção por função do banco.** `<schema>.purge_audit(integer)` (uma por schema, `SECURITY DEFINER`, `search_path` fixo)
  apaga só o que passou do prazo e tem um **piso** escrito dentro dela: a aplicação não consegue apagar o recente nem
  encurtar o prazo, só estendê-lo. Prazos (constantes em `AuditRetentionPolicy`, o mesmo número é o piso nas funções): 180
  dias para segurança (login, sessão, passkey, convite, permissão, pareamento) e 30 dias para comandos da TV. Mudar um
  prazo é uma migration nova. O `AuditPurgeService` chama as funções a cada 24 h, a primeira 10 min depois da partida
  (`AuditPurge:FirstRunDelayMinutes` e `AuditPurge:IntervalHours`); sem laço curto, para o banco gratuito poder dormir.
  `tv.watchdog_events` fica de fora: é um buffer rotativo do que o agente relata, não o registro de uma ação de alguém.
- **IP confiável.** Com `ForwardedHeaders:Enabled`, as redes privadas (10/8, 172.16/12, 192.168/16, loopback e as de IPv6
  equivalentes) são os únicos proxies confiáveis, e a cadeia de `X-Forwarded-For` é descascada da direita para a esquerda
  enquanto o salto for interno: o IP do cliente é o primeiro endereço público dessa cadeia (o Render acrescenta saltos internos
  em número variável depois do cliente, por isso não vale só a última entrada). O que o cliente mandou à esquerda disso é
  ignorado, e um peer público direto ignora o cabeçalho. Desligado (o padrão), o cabeçalho não vale nada.

## Como o `Program.cs` compõe os módulos

O Host só compõe: cada módulo é chamado explicitamente (`Add<M>Module` e `Map<M>Endpoints`), sem descoberta
por reflexão, e não define tipos próprios. Comentários-marcador mostram onde cada assunto entra:

- `// [composição: eventos]`, `// [composição: autenticação]`, `// [composição: passkeys]`,
  `// [composição: tv]`, `// [composição: training]`, `// [composição: shopping]` e
  `// [composição: devices-transport]` marcam, em ordem, o ponto de registro de serviços de cada assunto.
- `// [pipeline: autenticação]` marca onde autenticação e autorização entram no pipeline de requisição (depois
  de IP real, cabeçalhos, erros, arquivos estáticos e limite de requisições).

A ordem do pipeline importa; ao mexer nela, mantenha o IP real primeiro (o limite depende dele) e os
cabeçalhos e o tratamento de erros antes de qualquer resposta.
