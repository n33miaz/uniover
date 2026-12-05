# 0019. Fluxo de produção pela `develop`

- **Status:** Aceito
- **Data:** 23/11/2026
- **Substitui:** [ADR 0013](0013-fluxo-de-git.md)

## Contexto

A publicação passou a sair da `develop`. A versão identifica quais commits chegam ao ambiente de
produção, enquanto entregas sem incremento de versão podem ser integradas para uma publicação futura.

## Decisão

- A `develop` é a branch protegida de produção. A `main` fica parada para entregas. Ela hospeda o
  [seletor do canal](../apps/agent/tools/update-channel.json), cujo `production_ref` aponta para `develop`.
  A promoção por PR de `develop` para `main` foi descontinuada.
- Abra um PR por entrega para `develop`, a partir de uma branch curta `feature/<subject>` ou `fix/<subject>`.
  Use Conventional Commits, integre por **rebase and merge** após os checks exigidos e remova a branch
  de trabalho após o merge.
- Antes de preparar uma publicação, confirme uma execução completa e bem-sucedida da
  [Nightly](../.github/workflows/nightly.yml) no commit que está na ponta da `develop`. Confira o SHA
  fixado pela rodada. Na execução manual, selecione `develop`. Quando o agendamento está disponível na
  branch padrão, o workflow programado faz checkout explícito da `develop`. A confirmação da Nightly
  é uma etapa operacional anterior ao PR de versão, e o `gate` do Deploy a exige de novo antes de publicar.
- No PR de versão, use o [script de versão](../scripts/release-version.mjs) para incrementar o SemVer em
  [`VERSION`](../VERSION) no nível `patch`, `minor` ou `major`, conforme a mudança. A preparação sincroniza
  os metadados do web, do agente e da API, atualiza as versões dos módulos afetados em
  [`modules.json`](../modules.json) e acrescenta a entrada ao [`CHANGELOG.md`](../CHANGELOG.md).
  Valide a preparação com o mesmo script, reúna as alterações em um commit `chore: release x.y.z`
  e integre o PR por rebase.
- O [Deploy](../.github/workflows/deploy.yml) só segue no merge de versão: o job `gate` confere se o
  assunto (primeira linha) do commit de head do push é exatamente `chore: release x.y.z`. Nos outros merges ele encerra
  a execução com sucesso, sem migrar, publicar nem notificar. A execução manual (`workflow_dispatch`,
  inclusive o ensaio do alerta) passa sempre pelo `gate`. Antes de liberar uma publicação, por push ou
  manual, o `gate` consulta a API do GitHub com o `GITHUB_TOKEN` (`actions: read`): a execução mais recente
  da Nightly no commit publicado precisa ter terminado com sucesso. Quando o commit tem um pai só e mexe
  apenas nos arquivos que `release-version.mjs --prepare` escreve (`--files` lista esses arquivos), uma
  execução no pai também vale, e a mais recente entre os dois decide. Execuções de `pull_request` não
  contam. Sem execução, ou com a mais recente vermelha, cancelada ou em andamento, o `gate` falha com o SHA
  e o link, e o notify abre a issue de publicação. Para retomar, espere ou rode a Nightly no commit indicado
  e reexecute o Deploy. O ensaio do alerta não consulta a Nightly, porque não publica. Como segunda proteção, se `VERSION` coincide
  com a maior tag `v*` e ela aponta para outro commit, o workflow encerra com sucesso, sem publicar
  nem migrar o banco. Para uma publicação, `version` roda `--verify` antes das
  migrações. A versão precisa superar a maior tag de versão. A igualdade é permitida para republicar o
  mesmo commit. Versões inválidas, inferiores ou divergentes dos metadados falham nessa etapa.
- Pushes com o prefixo `chore: release ` no assunto e execuções manuais de publicação compartilham a fila
  de produção. O Deploy processa uma execução por vez nesse grupo e mantém até 100 pendentes. O ensaio
  do alerta usa um grupo próprio.
- O Deploy aplica migrações retrocompatíveis no Neon antes de acionar o Render para o commit da
  execução. Após `/health/version` confirmar o SHA e as verificações do PWA e da API passarem, o job
  `release` cria automaticamente a tag `vX.Y.Z` no commit publicado e o GitHub Release com a entrada do
  changelog. Uma nova execução para o mesmo commit pode completar a publicação usando a tag existente.

## Consequências

- O histórico de entregas fica linear. Cada versão publicada vincula o código no ar às notas da versão.
- Durante a troca no Render, a API anterior ainda usa o esquema já migrado. Mudanças incompatíveis
  no banco precisam ser feitas em etapas.

## Alternativas consideradas

- Manter a promoção para `main` acrescentaria uma segunda integração para cada publicação.
- Criar tags e releases manualmente exigiria conferir à parte se o commit marcado corresponde ao código no ar.
