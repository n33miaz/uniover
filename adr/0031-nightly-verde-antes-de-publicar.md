# 0031. Nightly verde no commit testado antes de publicar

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
   SHA fixado pelo job `plan` (o mesmo que todos os jobs de teste usam no checkout). O gate lê os jobs de cada
   execução pela API. Execução sem esse job (anterior à mudança, ou cujo `plan` falhou) é não verificada: não
   vale como sucesso nem como bloqueio, e o gate falha fechado se nenhuma execução testou o candidato.
3. **Candidatos.** O commit publicado e, quando ele tem um pai só e mexe apenas nos arquivos que
   `scripts/release-version.mjs --files` lista (os que `--prepare` escreve), o pai. A execução mais recente que
   testou qualquer um dos dois decide. Execuções de `pull_request` não valem: testam o merge do PR.
4. **Janela.** O gate examina as 50 execuções mais recentes de cada evento (`NIGHTLY_RUNS`, até 100). Um commit
   testado só além dela conta como ausente.
5. **Efeito do agendamento usar o arquivo da branch padrão.** O `schedule` só dispara a partir do `nightly.yml` da
   branch padrão, a `develop`. Enquanto a `develop` não tiver o job `tested commit`, as execuções agendadas não
   dizem o que testaram e o gate as trata como não verificadas. Nesse intervalo, a evidência para publicar vem de
   uma execução por `workflow_dispatch` na `develop` (o arquivo é o da própria execução).

## Consequências

- Publicar exige uma Nightly verde no código que vai ao ar, não só a disciplina de quem coordena o release.
- Mudar o nome do job `tested commit` exige mudar o gate (`release-gate.sh`) no mesmo PR; o teste
  `release-gate.test.sh` cobre os dois sentidos do descasamento entre `head_sha` e commit testado.
- Até o `nightly.yml` com o job chegar à `develop` e rodar no horário, o primeiro release depende de uma Nightly manual na `develop`.

## Alternativas consideradas

- **Comparar o `head_sha` da execução.** Rejeitada: no horário ele é o da `develop` no disparo, não necessariamente o
  commit que o `plan` fixou e os testes usaram.
- **Artefato com o SHA.** Equivalente, mas exige baixar e abrir um arquivo por execução; o nome do job sai na
  mesma chamada de jobs, sem permissão a mais.
- **Manter só a etapa operacional dos ADRs 0019 e 0029.** Rejeitada: foi o que deixou passar o caso em que a Nightly ficou
  vermelha com o `ci-ok` verde.
