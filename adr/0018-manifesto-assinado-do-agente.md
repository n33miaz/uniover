# 0018. Manifesto assinado para atualização do agente

- **Status:** Aceito
- **Data:** 11/11/2026

## Contexto

O agente baixava o arquivo do commit apontado pelo canal e conferia o zip e os arquivos de
`apps/agent` contra a árvore obtida pela API do GitHub. Quando essa árvore não estava disponível,
por rede ou limite de consultas, ele seguia apenas com a conferência do zip. Isso deixa a raiz de
confiança dependente de uma resposta online que pode falhar justamente durante uma atualização.

## Decisão

Com o segredo de assinatura cadastrado, todo Release publicado inclui `uniover-agent-manifest.json`. O manifesto contém formato, versão,
commit, URL canônica do zip do commit, SHA-256 desse zip, um número crescente (`sequence`, os
segundos Unix da assinatura) e uma validade (`expires`, também em segundos Unix). Esses campos, em JSON canônico, são
assinados com Ed25519. A privada existe apenas no segredo `AGENT_SIGNING_KEY` do ambiente protegido
de publicação; a lista de públicas confiáveis fica embutida no agente para permitir rotação.

A exigência depende da **chave embutida**, não da presença do manifesto: se bastasse o Release não
trazer o manifesto para o agente seguir, quem controlasse o Release o omitiria. Com a lista de
públicas embutida não vazia, o agente não prepara nada antes de obter um manifesto válido; depois do
download, confere o SHA-256 autenticado.

**Alvo.** Com a lista não vazia, o commit a instalar é o do manifesto do último Release, e o ramo do
canal não é consultado. O agente confere a assinatura antes de usar qualquer campo, depois o formato
e o `sequence`, e só então o commit vale para as demais etapas (em dia, bloqueado, adiado, preparado,
mesmos arquivos, download e árvore). Os commits que entram no ramo depois de um Release esperam o
próximo: todos os PCs seguem versões publicadas, qualquer que seja o canal. Com a lista vazia, o alvo
é o ramo do canal.

**Anti-rebaixamento.** O agente guarda em `runtime/manifest-sequence.txt` o maior `sequence`
aceito (com o commit) e recusa manifesto de outro commit com número menor ou igual. Sem isso,
quem controlasse o repositório e os Releases repontaria o canal para um commit antigo, de manifesto
ainda válido, e o agente instalaria uma versão vulnerável. O mesmo commit com o mesmo número passa,
por ser a nova tentativa de uma atualização que falhou. Um rollback legítimo exige publicar de novo,
com número novo.

**Só para a frente.** Além do `sequence`, a versão assinada precisa ser maior que a instalada; igual ou
menor significa "em dia". A regra vale com ou sem `sequence` guardado, porque um PC pode estar num
commit posterior ao último Release, por ter seguido o ramo ou por uma reinstalação. A versão instalada
vem do `pyproject.toml` que acompanha o pacote. Ela é comparável com a do manifesto, lida do `VERSION`
da raiz: `scripts/release-version.mjs` grava as duas juntas, no formato `X.Y.Z`, e a publicação confere
que são iguais. Por isso o manifesto não precisa de outro campo. Entre dois Releases o ramo mantém o
número do último, e o PC fica onde está até o próximo. Voltar ao conteúdo de uma versão anterior
exige publicá-lo com número de versão novo. Se a versão instalada não puder ser lida, vale o Release
assinado.

**Validade.** `expires` é, por padrão, 90 dias depois do `sequence` (`--expires-days`). O agente exige
o campo, mas a data nunca impede a atualização: um PC desligado por meses precisa receber o Release
mais novo, e o relógio dele pode estar errado. Passada a data, o agente segue, registra um aviso por
execução e o repete na mensagem do resultado, o que mostra que os Releases pararam de avançar. A troca
é consciente: a validade informa, e quem ordena as versões são o `sequence` e o número da versão.

**Árvore do GitHub.** Sem assinatura ativa, a árvore é obrigatória: indisponível ou divergente, o
pacote é recusado, e não existe caminho "só com o zip". Com manifesto válido, ela vira conferência
extra: a falha da consulta (rede, limite da API) não recusa e vira aviso no registro, mas a
divergência recusa. Assim bloquear `api.github.com` não impede atualizações já autenticadas.

O job que assina roda após a criação do Release. Com o segredo cadastrado, assina e anexa o
manifesto, e falha se a chave dele não estiver entre as embutidas quando a lista não é vazia. Sem o
segredo, depende da lista: **com chave embutida no commit publicado o job falha** (não pode sair
versão com chave sem manifesto, pois os agentes dela passariam a exigi-lo e ficariam sem caminho de
atualização); **sem chave embutida** apenas emite `::warning::` e a publicação segue. Não existe
chave "provisória" embutida que bloqueie o Release. A decisão fica em
`sign_agent_manifest.py activation`, coberta por testes.

## Ativação em dois passos

A ordem importa: a versão que lê o alvo no manifesto e exige `expires` é publicada antes, ou junto, da
que embute a primeira chave, e o segredo é cadastrado antes de publicar a versão com a chave. Assim o
primeiro Release com chave já sai com o manifesto que os agentes dele vão ler.

1. **Lista vazia (esta versão).** O agente não consulta o manifesto: segue com zip e árvore
   conferida, e registra uma vez por execução que a assinatura ainda não está ativa. Assim o PC
   do dono não fica preso numa versão sem conseguir atualizar. O dono gera o par com
   `tools/sign_agent_manifest.py generate-key`, que grava a privada como `AGENT_SIGNING_KEY` no
   ambiente `production` sem mostrá-la, e a pública entra em `MANIFEST_PUBLIC_KEYS` numa versão publicada
   (assinada a partir do Release dela).
2. **Lista com chave real (a partir dessa versão).** Manifesto válido é obrigatório: sem ele,
   assinatura que não confere ou hash diferente, nada é instalado. Agentes anteriores ao passo 1
   seguem o fluxo antigo até instalarem uma versão com a chave.

## Second signature: ML-DSA-65 (31/12/2026)

Ed25519 does not resist a large quantum computer. A Release can therefore carry a second signature,
ML-DSA-65 (FIPS 204), over the same canonical bytes. Ed25519 stays: an agent with an ML-DSA-65 public key
embedded requires **both**, so breaking one algorithm is not enough to forge an update.

- **Separate file.** The signature, in Base64, is the Release asset `uniover-agent-manifest.mldsa65`. The
  parser of the released agents (0.90.0 included) refuses a manifest with a field it does not know, so
  a new field would lock out every PC that already requires the manifest. A test keeps that parser.
- **Signer.** With the secret `AGENT_SIGNING_KEY_PQ` (32-byte seed, Base64) in the `production`
  environment, the job signs and attaches both. Without it, the Release goes out as before.
- **Agent.** `MANIFEST_PUBLIC_KEYS_PQ` decides, never the contents of the Release. Empty, the second file is not even
  fetched. With a key, a missing or wrong second signature refuses the update before the download. The
  two files are read one after the other; if a new Release appears in between, that attempt is refused and
  the next one reads a matching pair.
- **Publication.** The job fails, with the Release still a draft, when the agent embeds an ML-DSA-65 key and the
  secret is missing or has another key, or when there is no Ed25519 key embedded.

### Order

Each step waits for the previous one. Skipping one can leave every PC without updates.

1. **The secrets exist.** `generate-key --algorithm ml-dsa-65` creates the pair, stores the private key as
   `AGENT_SIGNING_KEY_PQ` through the standard input of `gh` and shows only the public key. It refuses to
   replace an existing secret. `AGENT_SIGNING_KEY` must exist too: the second signature never goes out alone.
2. **One Release goes out with both signatures**, with `MANIFEST_PUBLIC_KEYS_PQ` still empty. The log of the job
   shows the public key that signed. Download both files of the public Release and check them against that key.
3. **The agent's own fetch reads that public Release**, before any key is embedded, Ed25519 included. A download by
   browser or `gh` does not prove that the agent can get the files. From `apps/agent`, outside the drill, this must
   print both sizes:
   `uv run python -c "from uniover_agent.adapters import self_update as u; print(len(u.fetch_manifest()), len(u.fetch_manifest_signature_pq()))"`.
   For a Release with Ed25519 only, call `fetch_manifest` alone.
4. **Only a later Release embeds that public key**, together with, or after, the Ed25519 one. From the installation of
   that version on, the PC requires both signatures in every following Release.

### Rotation

1. Create the new pair under another name: `generate-key --algorithm ml-dsa-65 --name AGENT_SIGNING_KEY_PQ_2`.
2. Publish a version that embeds the old and the new public keys, still signed with the old one.
3. When every PC runs that version or a later one, make `deploy.yml` read the new secret in
   `AGENT_SIGNING_KEY_PQ`.
4. Remove the old public key in a later version, and only then delete the old secret.

A PC that stayed off during the whole rotation knows only the old key and must be reinstalled.

### Going back

- **No public key embedded yet:** delete the secret. The next Release goes out with Ed25519 only, or as
  before, and no agent notices.
- **Public key already embedded:** publish a version with the list empty, **still with both signatures**, and
  keep the secret until no PC runs a version that embeds the key. The job cannot detect a secret removed too
  early, because the published commit no longer has the key.
- **Secret lost with the key embedded:** the installed agents refuse every update and must be reinstalled. A secret
  cannot be read back. To reduce this risk, embed from the start a second public key whose private key is in
  another secret.

## Risco aceito: a chave é exposta ao código do checkout

O passo de assinatura injeta `AGENT_SIGNING_KEY` (e `AGENT_SIGNING_KEY_PQ`) no ambiente e executa
`tools/sign_agent_manifest.py` do checkout. Quem conseguir alterar o repositório e publicar um commit
poderia alterar esse script para vazar a chave (o mascaramento de log não resiste a uma codificação).
Aceito por ora, por decisão do dono, porque quem altera o repositório já controla o que a produção
publica. Mitigação recomendada: assinar num job separado em ambiente protegido com aprovação do dono,
ou rodar só código fixado por SHA de uma ref protegida (ou KMS/HSM via OIDC). Se o risco deixar de ser
aceito, é a primeira coisa a fechar.

## Bootstrap

Enquanto a lista de chaves está vazia, a atualização não é autenticada: o agente confia no que o
repositório anuncia (árvore coerente com o zip). A primeira versão com chave precisa chegar por um
canal em que isso seja aceitável, e só depois dela a atualização passa a ser de fato assinada.

## Consequências

- Com a assinatura ativa, uma correção chega aos PCs quando vira Release, e não quando entra no ramo.
- A disponibilidade do Release e da API de árvore passa a ser requisito para atualizar, não para
  continuar controlando o PC.
- A privada não entra no repositório, em argumentos nem em arquivo da esteira.
- Rotação exige sobrepor públicas por pelo menos uma versão distribuída; remover a antiga antes
  disso deixaria agentes antigos sem aceitar a nova assinatura.
- Esta decisão substitui a raiz de confiança descrita na decisão 0016; as regras de preparo,
  ponteiro, prova e volta atrás daquela decisão continuam válidas.

## Alternativas consideradas

- **Manter a árvore do GitHub como única raiz de confiança:** a indisponibilidade dela levava o
  agente a aceitar só o zip, sem autenticação independente.
- **Aceitar a instalação sem manifesto quando o Release não o traz:** deixaria um atacante omitir
  o manifesto para escapar da assinatura; por isso a exigência vem da chave embutida.
- **Chave "sentinela" embutida que bloqueia o Release até o cadastro:** travava a publicação
  inteira e, com ela, as atualizações do PC do dono.
