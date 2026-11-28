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
  é uma etapa operacional anterior ao PR de versão.
- No PR de versão, use o [script de versão](../scripts/release-version.mjs) para incrementar o SemVer em
  [`VERSION`](../VERSION) no nível `patch`, `minor` ou `major`, conforme a mudança. A preparação sincroniza
  os metadados do web, do agente e da API, atualiza as versões dos módulos afetados em
  [`modules.json`](../modules.json) e acrescenta a entrada ao [`CHANGELOG.md`](../CHANGELOG.md).
  Valide a preparação com o mesmo script, reúna as alterações em um commit `chore: release x.y.z`
  e integre o PR por rebase.
- O [Deploy](../.github/workflows/deploy.yml) só segue no merge de versão: o job `gate` confere se o
  assunto (primeira linha) do commit de head do push é exatamente `chore: release x.y.z`. Nos outros merges ele encerra
  a execução com sucesso, sem migrar, publicar nem notificar. A execução manual (`workflow_dispatch`,
  inclusive o ensaio do alerta) passa sempre pelo `gate`. Como segunda proteção, se `VERSION` coincide
  com a maior tag `v*` e ela aponta para outro commit, o workflow encerra com sucesso, sem publicar
  nem migrar o banco. Para uma publicação, `version` roda `--verify` antes das
  migrações. A versão precisa superar a maior tag de versão. A igualdade é permitida para republicar o
  mesmo commit. Versões inválidas, inferiores ou divergentes dos metadados falham nessa etapa.
- Pushes com o prefixo `chore: release ` no assunto e execuções manuais de publicação compartilham a fila
  de produção. O Deploy processa uma execução por vez nesse grupo e mantém até 100 pendentes. O ensaio
  do alerta usa um grupo próprio.
- O Deploy aplica migrações retrocompatíveis no Neon antes de acionar o Render para o commit da
  execução. Após `/health/version` confirmar o SHA, as verificações do PWA e da API passarem e o build
  do launcher terminar, o job `release` prepara o GitHub Release em rascunho para esse commit com a
  entrada do changelog, o APK do launcher e seu SHA-256. Uma reexecução para o mesmo commit pode
  retomar o rascunho, substituir o par do launcher e conferir os arquivos baixados do Release.
- No rascunho, `sign-agent-manifest` usa `AGENT_SIGNING_KEY` do ambiente `production` para assinar
  `uniover-agent-manifest.json`, anexá-lo e confirmar que o arquivo baixado é idêntico ao enviado.
  A reexecução pode substituir o manifesto de uma tentativa anterior no rascunho. Um segredo
  inválido bloqueia a publicação. Com chaves públicas embutidas no agente, a publicação também
  exige que o segredo esteja cadastrado e corresponda a uma delas. Na fase de ativação com a lista
  vazia, um segredo válido permite assinar e anexar o manifesto.
  Se a lista estiver vazia e o segredo faltar, o job emite um aviso e a publicação pode seguir sem
  manifesto. A ativação segue o [ADR 0018](0018-manifesto-assinado-do-agente.md).
- Só o job `publish` torna o Release público, após o sucesso dos dois jobs anteriores. Ele exige o
  APK e o SHA-256 com upload completo, além do manifesto quando a execução o assinou. O Release
  permanece em rascunho se faltar um anexo exigido ou se já houver um Release estável de versão
  superior. A tag `vX.Y.Z`, se ainda não existir, é criada no SHA confirmado ao publicar. Até a
  publicação, o Release anterior continua em `latest`.
- Se a reexecução encontrar o Release já público, `release` confere se a tag aponta para o SHA da
  execução e verifica o SHA-256 do APK baixado com o checksum publicado. `sign-agent-manifest`
  baixa o manifesto se o upload estiver completo e valida o arquivo sem usar o segredo de assinatura.
  Com chaves embutidas, ele exige o manifesto para o commit da execução e aplica a mesma validação
  do agente, incluindo a assinatura Ed25519. Com a lista vazia, a ausência do manifesto gera um
  aviso e, se o arquivo existir, ele precisa ser um objeto JSON com o commit esperado. Uma falha
  de download ou de validação faz a reexecução falhar. Os jobs preservam os anexos e o estado
  público do Release.

## Consequências

- O histórico de entregas fica linear. Cada versão publicada vincula o código no ar às notas da versão.
- Durante a troca no Render, a API anterior ainda usa o esquema já migrado. Mudanças incompatíveis
  no banco precisam ser feitas em etapas.

## Alternativas consideradas

- Manter a promoção para `main` acrescentaria uma segunda integração para cada publicação.
- Criar tags e releases manualmente exigiria conferir à parte se o commit marcado corresponde ao código no ar.
