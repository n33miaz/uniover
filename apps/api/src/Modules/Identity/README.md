# Identity: por que as sessões acabam

Regra do produto: só "Sair" ou uma revogação encerra uma sessão. Este documento diz como medir as que acabaram por outro
motivo. A rotação e a recuperação estão nos ADRs [0011](../../../../../adr/0011-autenticacao.md),
[0015](../../../../../adr/0015-recuperacao-do-refresh.md),
[0037](../../../../../adr/0037-cadeia-curta-na-recuperacao-do-refresh.md),
[0053](../../../../../adr/0053-prova-antes-de-encerrar-a-sessao.md) e
[0054](../../../../../adr/0054-prova-do-aparelho-sem-o-cookie.md).

## O log `Session ended`

Cada sessão que acaba, vista do aparelho ("Sair", ou a recusa que leva à tela de entrada), escreve uma linha:

```
Session ended: reason=no-proof browser=safari platform=iphone installed=yes
```

Não há conta, IP, token nem `User-Agent` inteiro. `browser` e `platform` vêm de listas fechadas; `installed` diz se o app
estava aberto pela tela de início. Uma sessão revogada aparece quando o aparelho dela tenta renovar, com o motivo da
revogação. O aparelho que perdeu o cookie e avisa que vai provar a chave só escreve a linha se a prova também for recusada.

| `reason`                                                                                 | O que aconteceu                                                                                        |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `logout`                                                                                 | A pessoa tocou em "Sair".                                                                              |
| `session-revoked`, `guest-revoked`, `guest-paused`, `password-changed`, `password-reset` | Alguém encerrou a sessão de propósito.                                                                 |
| `account-unavailable`                                                                    | A conta foi desativada ou não existe mais.                                                             |
| `expired`                                                                                | Ninguém usou a sessão durante `RefreshSlidingDays` (60 dias).                                          |
| `absolute-limit`                                                                         | A sessão chegou a `RefreshAbsoluteDays` (365 dias), mesmo com uso diário.                              |
| `no-proof`                                                                               | Um token já girado voltou sem a prova mais que `RefreshProofRequestLimit` vezes, ou só com parte dela. |
| `no-key`                                                                                 | Um token já girado voltou após `ReuseGraceSeconds` (3 s) e a sessão não tem chave: acaba no 1º pedido. |
| `window`                                                                                 | A resposta se perdeu há mais de `RefreshRecoverySeconds` (7 dias), e a prova pedida não veio.          |
| `successor-used`                                                                         | O token seguinte já tinha sido usado, e a prova pedida não veio.                                       |
| `chained`                                                                                | Recuperações seguidas demais (`RefreshRecoveryChainLimit`), e a prova pedida não veio.                 |
| `bad-signature`, `challenge-invalid`, `challenge-replayed`                               | A prova não confere, é de outro desafio ou já foi usada.                                               |
| `reuse`                                                                                  | A sessão já tinha sido encerrada por um dos motivos de `no-proof` a `challenge-replayed`.              |
| `unknown-token`                                                                          | O cookie não é de nenhuma sessão guardada.                                                             |
| `no-cookie`                                                                              | O pedido veio sem cookie: **inclui todo visitante que nunca entrou**. Só serve para comparar períodos. |

Os motivos de `no-proof` a `reuse` são os que respondem a "o app me tirou sozinho".

### Contar

Os logs são JSON, uma linha por evento. Filtro no painel de logs: `Session ended:`. Por motivo, no iPhone:

```sh
jq -r 'select(.Category == "UniOver.Modules.Identity.Security.SessionEndLog" and .State.Platform == "iphone")
  | [.State.Reason, .State.Browser, .State.Installed] | @tsv' api.log | sort | uniq -c | sort -rn
```

O log vive o tempo que a hospedagem o guarda. Para um período maior, a trilha tem os encerramentos por reuso, as sessões
que a chave do aparelho manteve e os pedidos de prova. Em `refresh_recovered` o motivo é o que encerraria a sessão
(`no-cookie`, `unknown-token`, `successor-used`, `window`, `chained`, ou `no-proof` se o cookie ainda se recuperaria);
`resposta-perdida` é a recuperação do cookie cuja resposta se perdeu, que grava o tempo desde a rotação (`after-412s`):

```sql
SELECT date_trunc('week', occurred_at) AS semana,
       event,
       CASE event
         WHEN 'refresh_reuse_detected' THEN split_part(detail, '|', 2)
         WHEN 'refresh_recovered' THEN CASE WHEN detail LIKE 'after-%' THEN 'resposta-perdida' ELSE detail END
       END AS motivo,
       count(*)
FROM identity.login_audit
WHERE event IN ('refresh_reuse_detected', 'refresh_recovered', 'refresh_proof_requested')
GROUP BY 1, 2, 3
ORDER BY 1 DESC, 4 DESC;
```

As contas que a chave manteve nos últimos 7 dias, para comparar com os encerramentos do log no mesmo período:

```sql
SELECT detail AS motivo, count(*) AS sessoes, count(DISTINCT user_id) AS contas
FROM identity.login_audit
WHERE event = 'refresh_recovered' AND detail NOT LIKE 'after-%' AND occurred_at > now() - interval '7 days'
GROUP BY 1
ORDER BY 2 DESC;
```

## O que não encerra a sessão

- **Cookie perdido, desconhecido ou velho demais, com a chave no aparelho.** O app prova a chave sem usar o cookie
  (`/auth/refresh/device/challenge` e `/auth/refresh/device`) e recebe o próximo token; a cópia do cookie que exista deixa
  de valer. Uma sessão encerrada não volta por aqui, e uma prova recusada não encerra a de ninguém.
- **Cookie já girado sem desafio nem prova, dentro do limite.** O aparelho pode ter perdido o cookie novo (o app foi
  fechado antes de o navegador gravá-lo). Se a sessão tem chave registrada, a API responde 409 `refresh-conflict`, sem emitir nem revogar nada, e grava
  `refresh_proof_requested`. O app responde com a recuperação: desafio, assinatura, refresh. São até
  `RefreshProofRequestLimit` pedidos por token (padrão 3; 0 encerra no primeiro), e a conta recomeça quando a prova
  confere. No pedido seguinte ao limite a sessão acaba como `no-proof`, ou com o motivo que já impedia o cookie de se
  recuperar sozinho (`successor-used`, `window`, `chained`): um aparelho que perdeu a chave chega à tela de entrada.
- **Sessão que nasceu sem chave.** O refresh comum seguinte registra uma, e daí em diante ela é como as outras.
- **Desafio de recuperação vencido.** A página pode ser suspensa entre receber o desafio (`RefreshChallengeSeconds`, 2
  minutos) e mandar a prova. Se a assinatura confere e o desafio nunca foi usado, a API responde 409, sem emitir nem
  revogar nada, e o app pede outro. Assinatura errada ou desafio já usado revogam a família, como sempre.
- **Chave do aparelho ilegível.** Ao voltar da suspensão o WebKit pode derrubar a conexão do IndexedDB. O app fica em
  "sessão a confirmar" e tenta de novo, sem reapresentar o cookie já girado.
- **Rede, tempo esgotado, 409, 429, 5xx e um 401 que a API não escreveu** (sem `application/problem+json`).
