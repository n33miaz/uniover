# 0031. Nightly verde no commit testado antes de publicar

- **Status:** Aceito
- **Data:** 04/12/2026 (nova tentativa e escopo sem produto em 05/12/2026)
- **Atualiza:** [ADR 0019](0019-production-flow.md) e o ponto "Nightly antes da versão" do [ADR 0029](0029-uso-do-canal-da-tv-por-evento-e-nightly-antes-da-versao.md)

## Contexto

O [ADR 0019](0019-production-flow.md) manda confirmar a Nightly verde na ponta da `develop` antes do PR de versão,
mas só como etapa operacional: nada no [Deploy](../.github/workflows/deploy.yml) impedia publicar com a Nightly
vermelha, ausente ou ainda em andamento.

O [ADR 0029](0029-uso-do-canal-da-tv-por-evento-e-nightly-antes-da-versao.md) tornou a confirmação obrigatória,
mas manteve a etapa operacional (o Deploy não consulta a Nightly) e deixou a automação para decisão própria. Este
registro é essa decisão: substitui o ponto "Nightly antes da versão" do ADR 0029; o restante dele continua valendo.

Conferir o `head_sha` da execução não basta. No horário (`schedule`) o `head_sha` é o da ponta da `develop`, a branch
padrão, no instante do disparo; a rodada fixa o commit só depois, no job `plan`, e a `develop` pode avançar nesse
intervalo. Em `workflow_dispatch` o `head_sha` é o da branch escolhida. Comparar `head_sha` pode aceitar um sucesso que
testou outro commit; o commit realmente testado é o que o `plan` fixou.

## Decisão

1. **O gate do Deploy exige a Nightly verde que testou o commit publicado.** Antes de liberar uma publicação, por
   push ou manual (o ensaio do alerta não publica e fica de fora), o job `gate` consulta a API do GitHub com o
   `GITHUB_TOKEN` (`actions: write` por causa do item 7; nenhum segredo novo). A execução mais recente da Nightly
   que testou o candidato precisa ter terminado com sucesso. Ausente, vermelha, cancelada ou em andamento (com as
   exceções dos itens 7 e 8), o gate falha com o SHA e o link da execução, e o notify abre a issue de publicação.
2. **Quem diz o que foi testado é um job, não o `head_sha`.** O `nightly.yml` tem o job `tested commit <sha>`, com o
   SHA fixado pelo job `plan` (o mesmo que todos os jobs de teste usam no checkout). O gate lê os jobs pela API da
   mesma tentativa (`run_attempt`) que a lista de execuções informou, a do status e da conclusão: uma nova tentativa
   faz checkout de novo e pode testar outro commit. Execução sem esse job (anterior à mudança, ou cujo `plan` falhou)
   é não verificada: não vale como sucesso nem como bloqueio, e o gate falha fechado se nenhuma execução testou o
   candidato.
3. **Candidatos.** O commit publicado e, quando ele tem um pai só, só modifica arquivos que
   `scripts/release-version.mjs --files` lista (os que `--prepare` escreve) e cada um mudou apenas no que `--prepare`
   escreve, o pai. O gate confere o conteúdo, não só o caminho: lê cada arquivo no pai e no commit pela API e roda
   `release-version.mjs --version-only`. VERSION é uma linha SemVer; o `modules.json` tem só os módulos, com SemVer;
   o CHANGELOG ganha uma entrada no topo e o resto fica igual; nos demais, desfazer a troca de versão devolve o pai
   byte a byte, e toda versão escrita é SemVer e a mesma. Uma dependência nova no `package.json`, no lock ou no
   `uv.lock` não passa: exige a Nightly no próprio commit. A execução mais recente que testou qualquer um dos
   candidatos decide. Execuções de `pull_request` não valem: testam o merge do PR.
4. **Janela.** O gate examina as 50 execuções mais recentes de cada evento (`NIGHTLY_RUNS`, até 100). Um commit
   testado só além dela conta como ausente.
5. **Só a Nightly da `develop`.** Valem apenas execuções cuja branch é a `develop` (`NIGHTLY_BRANCH`): a API filtra
   e o gate confere de novo o `head_branch`. Uma execução manual em outra branch roda o `nightly.yml` daquela branch
   e não conta. O commit de release chega à `develop` pelo push que dispara o Deploy (o ramo de produção em
   `apps/agent/tools/update-channel.json` é a `develop`), então a Nightly do horário ou uma manual na `develop` o
   testa ali antes de qualquer outro ramo. Se nenhuma execução da `develop` testou o candidato, o gate falha fechado.
6. **Efeito do agendamento usar o arquivo da branch padrão.** O `schedule` só dispara a partir do `nightly.yml` da
   branch padrão, a `develop`. Enquanto a `develop` não tiver o job `tested commit`, as execuções agendadas não
   dizem o que testaram e o gate as trata como não verificadas. Nesse intervalo, a evidência para publicar vem de
   uma execução por `workflow_dispatch` na `develop`, disparada depois que o `nightly.yml` com o job `tested commit`
   chegou à `develop` (o arquivo é o da própria execução; uma manual anterior não tem o job e não vale).
7. **Uma nova tentativa antes do vermelho (05/12/2026).** Se a execução que decide terminou com `failure`,
   `cancelled` ou `timed_out`, o gate roda de novo os jobs com falha dela (`gh run rerun --failed`) e espera a nova
   tentativa terminar (`NIGHTLY_RERUN_WAIT`, padrão 90 min; o job `gate` tem 100 min, e subir a espera exige subir esse limite). O orçamento conta pelo número da
   tentativa, não por execução do gate: a execução só ganha nova tentativa enquanto `run_attempt` ≤ `NIGHTLY_RETRIES`
   (padrão 1; 0 desliga). Assim, rodar o Deploy de novo, ou uma nova tentativa manual já feita, não lava um vermelho
   repetido. A nova tentativa reaproveita a saída do `plan`, então testa o mesmo commit; o gate confere o
   `tested commit` dela e recusa outro. Verde, publica com `::notice::` e uma linha "Nightly flaky" no resumo do job;
   vermelha, cancelada, fora do prazo ou com outro commit, o gate falha como antes. Execução em andamento não ganha
   nova tentativa. O job `gate` passa a ter `actions: write`, a única permissão a mais, e só nele.
8. **Escopo sem produto (05/12/2026).** Quando o commit só muda a versão (o caso do item 3) e tudo o que mudou da tag
   do release anterior (`v` + a VERSION do pai) até o pai casa com `NIGHTLY_SOFT_PATHS` (padrão `docs/** **/*.md
   **/tests/** **/*.test.* .github/** adr/**`), Nightly ausente, vermelha ou em andamento vira `::warning::` e não
   bloqueia, sem esperar nova tentativa. `**/` casa zero ou mais pastas (`**/*.md` pega o `README.md` da raiz) e
   arquivo renomeado conta pelos dois nomes. Qualquer outro arquivo (`apps/**`, `packages/**`, migrations) mantém a
   regra dura, e também na dúvida: a VERSION do pai ou a comparação ilegível, status diferente de `ahead`, nenhum
   arquivo ou 300 ou mais (o teto da API de comparação).

## Consequências

- Publicar exige uma Nightly verde no código que vai ao ar, não só a disciplina de quem coordena o release.
- Mudar o nome do job `tested commit` exige mudar o gate (`release-gate.sh`) no mesmo PR; o teste
  `release-gate.test.sh` cobre os dois sentidos do descasamento entre `head_sha` e commit testado.
- Até o `nightly.yml` com o job chegar à `develop` e rodar no horário, o primeiro release depende de uma Nightly manual
  na `develop`, disparada só depois que o job `tested commit` está na `develop`.
- Mudar o que `--prepare` escreve exige mudar `--version-only` no mesmo PR; o teste de `release-version.test.mjs`
  passa o resultado real de `--prepare` pela conferência.
- Linha de base (05/12/2026, 14 dias): 14 releases, mediana de 21,5 h do merge à produção, Nightly verde em 57% das
  execuções; das 16 vermelhas, ao menos 9 eram testes instáveis, e o gate sem nova tentativa teria segurado 2 dos 14
  releases. A nova tentativa mira esses casos: um vermelho instável custa a espera da nova tentativa, não a próxima noite.
- O escopo sem produto não teria valido para nenhum dos 14 releases até a v0.81.2: todos mudaram `apps/agent`,
  `apps/web` ou `apps/api`. Os testes do web (`apps/web/e2e/**`, `*.spec.ts`) e os projetos de teste fora de
  `tests/` não estão na lista padrão; ampliá-la é ajustar `NIGHTLY_SOFT_PATHS`. Remedir em 05/01/2027 com o
  `soft_scope` sobre `git diff --name-status -M v<n-1> v<n>^` dos últimos 14 releases.
- A nova tentativa entra no grupo de concorrência da Nightly (`nightly-<ref>`): pode esperar uma rodada em andamento
  e, pendente, pode ser substituída por outra pendente; cancelada, continua vermelha e bloqueia. O job `gate` segura a
  fila da produção enquanto espera.

## Alternativas consideradas

- **Comparar o `head_sha` da execução.** Rejeitada: no horário ele é o da `develop` no disparo, não necessariamente o
  commit que o `plan` fixou e os testes usaram.
- **Artefato com o SHA.** Equivalente, mas exige baixar e abrir um arquivo por execução; o nome do job sai na
  mesma chamada de jobs, sem permissão a mais.
- **Nova tentativa da execução inteira.** Rejeitada: refaz o `plan`, que fixa o commit de novo e pode testar outro, e
  gasta a rodada toda para repetir um job.
- **Contar as novas tentativas por execução do gate.** Rejeitada: cada nova execução do Deploy ganharia outra chance
  até um vermelho real passar.
- **Manter só a etapa operacional dos ADRs 0019 e 0029.** Rejeitada: foi o que deixou passar o caso em que a Nightly ficou
  vermelha com o `ci-ok` verde.
