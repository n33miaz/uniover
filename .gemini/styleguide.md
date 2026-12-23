# Review style guide

The rules live in the project documentation. This file only says what to look at first in each area and where the rule
is written. When this file and the linked document disagree, the document wins.

## How to comment

- Write in English. The documentation, the code comments and the interface text are in Brazilian Portuguese on purpose;
  do not ask for a translation.
- Report defects first: security, data loss, broken contracts, then correctness. Say which input or state fails and
  what goes wrong.
- Name the document that a change breaks. The [decision index](../adr/README.md) shows which decisions are accepted,
  proposed or replaced.
- Skip formatting, import order and naming that the linters already check, and praise or summaries.
- A bug fix needs a test that fails without the fix.

## Priorities by area

### Accounts and sessions: `apps/api/src/Modules/Identity/`, `apps/api/src/UniOver.BuildingBlocks.Web/`

- Routes that became public, or that miss a policy, a rate limit or an audit record.
- Changes to token lifetime, refresh rotation, reuse detection, cookie flags or the confirmation of sensitive actions.
- Secrets, tokens or personal data in logs, query strings, responses or error messages.

Rules: [authentication](../adr/0011-autenticacao.md), [refresh recovery](../adr/0015-recuperacao-do-refresh.md) and its
[short chain](../adr/0037-cadeia-curta-na-recuperacao-do-refresh.md),
[authentication and audit in the API](../apps/api/README.md#autenticação),
[verified security facts](../docs/security/overview.md).

### Devices and PC control: `apps/api/src/Modules/Devices/`

- The server must check that the caller may use the target PC; an id sent by the client proves nothing.
- Pairing, device tokens, direct channel tickets and lock screen approval: expiry, single use, revocation and limits.

Rules: [PC control and screen](../adr/0021-controle-e-tela-do-pc-em-devices.md),
[access before logon](../adr/0025-acesso-antes-do-logon.md),
[reinstalled agent](../adr/0030-reinstalacao-do-agente-no-mesmo-pc.md),
[lock screen confirmation](../adr/0041-confirmacao-para-agir-na-tela-de-bloqueio.md),
[what the approval on the PC protects](../adr/0045-fronteira-da-aprovacao-no-pc.md).

### Ownership of shared data: `apps/api/src/Modules/Tv/`, `apps/api/src/Modules/Shopping/`

- Reads and writes that reach the TV or the shopping group of another account, including through the administrator role.
- Sharing links and invites: single use, expiry and revocation.
- Offline writes that are not idempotent.

Rules: [who owns a TV](../adr/0043-de-quem-e-a-tv.md), [shopping](../adr/0024-modulo-shopping.md).

### Module boundaries, data and events: `apps/api/src/`

- References to the inside of another module, and foreign keys, joins or queries across schemas.
- Edits to a migration that is already applied, long locks, and missing runtime role grants.
- Integration events written outside the transaction of the data, and handlers that are not idempotent.
- Background work that queries the database on a short interval.

Rules: [modular monolith](../adr/0002-monolito-modular.md), [slices and ports](../adr/0003-fatias-verticais-e-portas.md),
[one schema per module](../adr/0009-postgres-schema-por-modulo.md), [outbox](../adr/0010-eventos-com-outbox.md),
[persistence and events in the API](../apps/api/README.md#persistência-por-módulo).

### Contracts: `contracts/`

- Changes in the meaning or shape of a published message type instead of a new version.
- Fields sent to an older agent that did not declare the capability.
- Schemas changed without valid and invalid examples.

Rules: [contracts](../contracts/README.md), [agent contract](../adr/0008-contrato-do-agente.md).

### Windows agent: `apps/agent/`, `apps/windows-installer/`

- Messages that act before validation, inbound network ports, and secrets or message bodies in logs.
- File removal outside the agent folders, and more privilege than the task needs.
- Updates: signature, hash, protection against downgrade, and rollback.
- Accepted exception: the pipe between the agent and its secure desktop helper is validated by hand. See the
  `agent/secure-desktop` items in [contracts](../contracts/README.md).

Rules: [what is validated](../apps/agent/README.md#o-que-é-validado),
[core rule](../apps/agent/README.md#regra-do-núcleo), [updates](../adr/0016-atualizacao-do-agente.md),
[signed manifest](../adr/0018-manifesto-assinado-do-agente.md),
[per-user installation](../adr/0017-instalacao-por-usuario-no-windows.md),
[secure desktop](../adr/0036-controle-e-tela-no-desktop-seguro.md).

### Web app: `apps/web/`

- Anything that needs a weaker content security policy, and tokens kept outside memory.
- Service worker, offline queue and update changes that can lose data or keep an old version open.
- Interface text without i18n, missing accessible names, and loading, offline, error or empty states left out.
- Changes to the `id` or `scope` of an installed app.

Rules: [content security policy](../adr/0014-csp-com-nonce.md), [web app](../apps/web/README.md),
[offline queue](../apps/web/src/app/core/offline-queue/README.md), [design](../DESIGN.md),
[installed app scope](../adr/0038-escopo-raiz-nos-apps-dos-modulos.md).

### Android apps: `apps/mobile/`, `apps/tv-launcher/`

- Exported components, new permissions, and links, shares or files from other apps used without checks.

Rules: [Android app](../apps/mobile/README.md), [TV launcher security](../apps/tv-launcher/README.md#segurança).

### Workflows and releases: `.github/`, `Dockerfile`, `render.yaml`

- Wider token permissions, actions not pinned to a commit, and untrusted input inside scripts.
- Steps that expose a signing key or a deploy secret, or that publish before the checks pass.

Rules: [production flow](../adr/0019-production-flow.md),
[signing and publishing](../adr/0022-assinatura-e-publicacao-do-release.md),
[continuous deploy](../adr/0035-deploy-continuo-opcional.md).

### Third-party material: `assets-third-party/`, `apps/web/assets-third-party/`

- Files without the original license and notice, or changed in place.

Rules: [third-party material](../adr/0012-material-de-terceiros.md).
