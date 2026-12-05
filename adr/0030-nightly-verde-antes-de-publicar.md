# 0030. Nightly verde no commit testado antes de publicar

- **Status:** Aceito
- **Data:** 04/12/2026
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
   `GITHUB_TOKEN` (`actions: read`; nenhum segredo novo). A execução mais recente da Nightly que testou o candidato
   precisa ter terminado com sucesso. Ausente, vermelha, cancelada ou em andamento, o gate falha com o SHA e o link
   da execução, e o notify abre a issue de publicação.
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

## Consequências

- Publicar exige uma Nightly verde no código que vai ao ar, não só a disciplina de quem coordena o release.
- Mudar o nome do job `tested commit` exige mudar o gate (`release-gate.sh`) no mesmo PR; o teste
  `release-gate.test.sh` cobre os dois sentidos do descasamento entre `head_sha` e commit testado.
- Até o `nightly.yml` com o job chegar à `develop` e rodar no horário, o primeiro release depende de uma Nightly manual
  na `develop`, disparada só depois que o job `tested commit` está na `develop`.
- Mudar o que `--prepare` escreve exige mudar `--version-only` no mesmo PR; o teste de `release-version.test.mjs`
  passa o resultado real de `--prepare` pela conferência.

## Alternativas consideradas

- **Comparar o `head_sha` da execução.** Rejeitada: no horário ele é o da `develop` no disparo, não necessariamente o
  commit que o `plan` fixou e os testes usaram.
- **Artefato com o SHA.** Equivalente, mas exige baixar e abrir um arquivo por execução; o nome do job sai na
  mesma chamada de jobs, sem permissão a mais.
- **Manter só a etapa operacional dos ADRs 0019 e 0029.** Rejeitada: foi o que deixou passar o caso em que a Nightly ficou
  vermelha com o `ci-ok` verde.
