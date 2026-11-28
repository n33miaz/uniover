# 0022. Assinatura do manifesto antes da publicação do Release

- **Status:** Proposto
- **Data:** 28/11/2026

## Contexto

Quando a assinatura ocorre depois da publicação, o Release pode aparecer em `latest` antes de ter o
manifesto que agentes com chave embutida exigem. Se a assinatura falhar, a versão fica pública sem
esse anexo. Este ADR atualiza a etapa de publicação do [ADR 0019](0019-production-flow.md) e define
em que momento o manifesto do [ADR 0018](0018-manifesto-assinado-do-agente.md) entra no Release.

## Decisão

O [Deploy](../.github/workflows/deploy.yml) segue esta ordem para uma nova publicação:

1. `release` cria ou retoma o GitHub Release em rascunho para o SHA confirmado pelo Deploy. O
   rascunho inclui as notas do changelog, o APK do launcher e seu arquivo SHA-256. O job pode
   substituir o par no rascunho e compara o SHA-256 do APK baixado com o arquivo de checksum.
2. `sign-agent-manifest` usa `AGENT_SIGNING_KEY` do ambiente `production` para assinar e anexar
   `uniover-agent-manifest.json` ao rascunho e confere se o arquivo baixado é idêntico ao enviado.
   Uma retomada pode substituir o manifesto do rascunho. Segredo inválido bloqueia a publicação.
   Com chaves públicas embutidas, o segredo é obrigatório e deve corresponder a uma delas. Com a
   lista vazia, um segredo válido permite assinar. Se faltar, o job avisa e a publicação pode seguir.
3. `publish` publica após o sucesso de `release` e `sign-agent-manifest`. O
   [script de publicação](../.github/scripts/release-publish.sh) exige o upload completo do APK, do
   arquivo SHA-256 e do manifesto quando a execução o assinou. Uma versão estável superior já
   publicada bloqueia a saída do rascunho. Se a tag `vX.Y.Z` ainda não existir, o GitHub a cria no
   SHA confirmado ao publicar.

Em uma reexecução sobre um Release já público, `release` confere a tag e o SHA-256 do APK baixado.
`sign-agent-manifest` baixa o manifesto com upload completo e o verifica sem usar a chave privada.
Com chaves embutidas, o manifesto é obrigatório e passa pela validação do agente para o SHA da
execução, incluindo a assinatura Ed25519. Com lista vazia, a ausência gera aviso e um manifesto
presente deve ser um objeto JSON com o commit esperado. Falhas de download ou validação interrompem
a reexecução. Os jobs preservam o estado público e os anexos existentes.

## Consequências

- A versão anterior continua em `latest` enquanto os anexos exigidos são preparados e conferidos.
- Falhas na assinatura ou nos anexos exigidos deixam um rascunho que pode ser retomado para o mesmo SHA.

## Alternativas consideradas

- Publicar e anexar o manifesto depois expõe uma versão incompleta aos agentes que exigem assinatura.
