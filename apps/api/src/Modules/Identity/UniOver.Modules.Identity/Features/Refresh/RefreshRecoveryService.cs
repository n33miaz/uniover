using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Refresh;

/// <summary>Motivos que ficam no detalhe da auditoria quando um refresh já girado é recusado (e a família revogada).</summary>
internal static class RecoveryDenials
{
    /// <summary>O token foi revogado antes (sair, revogação, reuso anterior).</summary>
    public const string Revoked = "revoked";

    /// <summary>Girado há mais tempo que a janela de recuperação (ou a recuperação está desligada).</summary>
    public const string Window = "window";

    /// <summary>O sucessor que uma recuperação consumiu foi reapresentado, ou a cadeia de recuperações passou do teto.</summary>
    public const string Chained = "chained";

    /// <summary>Reapresentado sem a prova: faltou uma das partes, ou faltaram as duas mais vezes que o limite de pedidos.</summary>
    public const string NoProof = "no-proof";

    /// <summary>A família não tem chave do aparelho (sessão aberta sem ela ou antes desta regra).</summary>
    public const string NoKey = "no-key";

    /// <summary>O sucessor já foi usado, revogado ou venceu: alguém além do aparelho andou com a sessão.</summary>
    public const string SuccessorUsed = "successor-used";

    /// <summary>Desafio desconhecido, de outra família ou de outro token, ou com nonce errado.</summary>
    public const string ChallengeInvalid = "challenge-invalid";

    /// <summary>Desafio já consumido.</summary>
    public const string ChallengeReplayed = "challenge-replayed";

    /// <summary>
    /// Desafio vencido sem uso, com a assinatura certa: a página foi suspensa entre o desafio e a prova. É o único motivo que
    /// não revoga: só quem tem a chave da família chega aqui, e recebe apenas o convite para pedir outro desafio.
    /// </summary>
    public const string ChallengeExpired = "challenge-expired";

    /// <summary>A assinatura não confere com a chave da família.</summary>
    public const string BadSignature = "bad-signature";

    /// <summary>O motivo de fim de sessão de um pedido cujo cookie nem tem a forma de um token.</summary>
    public static string MissingOrUnknown(string? secret) =>
        string.IsNullOrEmpty(secret) ? SessionEndReasons.NoCookie : SessionEndReasons.UnknownToken;
}

/// <summary>
/// Resultado das condições que não dependem da prova: o sucessor e a chave, ou o motivo da recusa. A chave vem também com um motivo
/// que o aparelho ainda pode contornar provando-a (<see cref="RefreshRecoveryService.RequestProofAsync"/>); sem ela, a recusa encerra.
/// </summary>
internal sealed record RecoveryCandidate(RefreshToken? Successor, RefreshDeviceKey? Key, string? Denial);

/// <summary>
/// Regras comuns do refresh já girado: o que pode ser recuperado, o desafio de uso único, a prova e a revogação por
/// reuso. Tudo roda sob a trava da família e dentro da transação de quem chama.
/// </summary>
internal sealed class RefreshRecoveryService(IdentityDbContext db, LoginAuditWriter audit, UserAccessNotifier? access = null)
{
    /// <summary>
    /// Sessão derrubada pela pausa não é reuso de token (nada vazou): não revoga a família nem grava alerta de segurança.
    /// Devolve nulo quando não foi a pausa que encerrou o token; senão, se ela ainda vale (o app mostra o aviso) ou se a
    /// conta já foi retomada (só pede um login novo).
    /// </summary>
    public async Task<bool?> EndedByPauseAsync(RefreshToken token, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        if (token.RevokedReason != RevokeReasons.GuestPaused)
        {
            return null;
        }

        return await db.Users.AnyAsync(u => u.Id == token.UserId && u.PausedAt != null, cancellationToken);
    }

    /// <summary>
    /// Um token que já girou pode ser recuperado se, nesta ordem: foi girado há pouco, não é um sucessor que uma recuperação
    /// consumiu, a família tem chave do aparelho e o sucessor continua sem uso (ninguém andou com a sessão). Se o aparelho já o
    /// apresentou numa recuperação cuja resposta se perdeu, o sucessor é o fim da cadeia de recuperações (no máximo
    /// <see cref="RefreshPolicy.RecoveryChainLimit"/> elos).
    /// </summary>
    public async Task<RecoveryCandidate> CheckAsync(
        RefreshToken token, DateTimeOffset now, RefreshPolicy policy, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(policy);

        var denial = token.Eligibility(now, policy.RecoveryWindow) switch
        {
            RecoveryEligibility.NotRotated => RecoveryDenials.Revoked,
            RecoveryEligibility.OutsideWindow => RecoveryDenials.Window,
            RecoveryEligibility.AlreadyRecovered => RecoveryDenials.Chained,
            _ => null,
        };
        if (denial == RecoveryDenials.Revoked || policy.RecoveryWindow <= TimeSpan.Zero)
        {
            return new RecoveryCandidate(null, null, denial);
        }

        var familyId = token.FamilyId;
        var key = await db.RefreshDeviceKeys.AsNoTracking().SingleOrDefaultAsync(k => k.FamilyId == familyId, cancellationToken);
        if (key is null || denial is not null)
        {
            return new RecoveryCandidate(null, key, denial ?? RecoveryDenials.NoKey);
        }

        var successorId = token.ReplacedById;
        var successor = await db.RefreshTokens.SingleOrDefaultAsync(t => t.Id == successorId, cancellationToken);

        // A resposta da recuperação anterior também se perdeu: o aparelho ainda guarda o token que apresentou nela. Cada elo depois
        // dele só foi consumido por recuperações (ninguém o usou num refresh comum), então segue até o sucessor ainda sem uso.
        var links = 0;
        while (successor is { RevokedAt: null, ConsumedByRecovery: true, ReplacedById: { } nextId }
            && successor.FamilyId == familyId)
        {
            if (++links > policy.RecoveryChainLimit)
            {
                return new RecoveryCandidate(null, key, RecoveryDenials.Chained);
            }

            successor = await db.RefreshTokens.SingleOrDefaultAsync(t => t.Id == nextId, cancellationToken);
        }

        if (successor is null
            || successor.FamilyId != familyId
            || successor.UsedAt is not null
            || successor.RevokedAt is not null
            || successor.RecoveredAt is not null
            || successor.ExpiresAt <= now)
        {
            return new RecoveryCandidate(null, key, RecoveryDenials.SuccessorUsed);
        }

        return new RecoveryCandidate(successor, key, null);
    }

    /// <summary>
    /// Um token já girado de uma família com chave voltou sem desafio nem prova: grava o pedido da prova e devolve <c>true</c>, sem
    /// encerrar a sessão. Vale também quando o cookie sozinho não recupera mais (janela, sucessor usado, cadeia): o aparelho ainda
    /// pode provar a chave sem ele (<see cref="DeviceRefreshHandler"/>). Devolve <c>false</c> quando veio alguma das partes (a prova é conferida como sempre) ou quando o token já
    /// gastou <see cref="RefreshPolicy.ProofRequestLimit"/> pedidos desde a rotação ou a última recuperação dele. A conta é feita na
    /// auditoria, sob a trava da família: quem chama confirma a transação antes de soltá-la, então pedidos simultâneos não passam do
    /// limite.
    /// </summary>
    public async Task<bool> RequestProofAsync(
        RefreshToken token, DateTimeOffset now, RefreshPolicy policy, ClientInfo client, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(policy);
        ArgumentNullException.ThrowIfNull(client);

        if (client is not { RecoveryChallenge: null, RecoveryProof: null })
        {
            return false;
        }

        // Cada recuperação abre um ciclo com detalhe próprio: o horário sozinho não separa um pedido gravado no mesmo instante dela.
        var cycle = token.RecoveredAt is { } recoveredAt
            ? string.Create(System.Globalization.CultureInfo.InvariantCulture, $"{token.Id:N}|{recoveredAt.UtcTicks}")
            : token.Id.ToString("N");
        var detail = AuditAboutAccount.Detail(token.UserId, cycle);
        var since = token.RecoveredAt ?? token.UsedAt ?? now;
        var asked = await db.LoginAudit.CountAsync(
            a => a.OccurredAt >= since && a.Event == AuditEvents.RefreshProofRequested && a.Detail == detail, cancellationToken);
        if (asked >= policy.ProofRequestLimit)
        {
            return false;
        }

        // Quem apresentou o token não está autenticado: o ator fica nulo, como no reuso.
        audit.Add(null, AuditEvents.RefreshProofRequested, client, detail);
        await db.SaveChangesAsync(cancellationToken);
        return true;
    }

    /// <summary>
    /// Emite o desafio de uso único para o token (e apaga os anteriores da família: só o último vale). Devolve o valor
    /// que o cliente assina, <c>id.nonce</c>.
    /// </summary>
    public async Task<string> IssueChallengeAsync(
        RefreshToken token, DateTimeOffset now, RefreshPolicy policy, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(policy);

        var familyId = token.FamilyId;
        var staleBefore = now - TimeSpan.FromDays(1);
        await db.RefreshRecoveryChallenges
            .Where(c => c.FamilyId == familyId || c.ExpiresAt < staleBefore)
            .ExecuteDeleteAsync(cancellationToken);

        var (nonce, hash) = DeviceProof.NewNonce();
        var challenge = RefreshRecoveryChallenge.Create(familyId, token.Id, hash, now, policy.ChallengeLifetime);
        db.RefreshRecoveryChallenges.Add(challenge);
        await db.SaveChangesAsync(cancellationToken);
        return DeviceProof.FormatChallenge(challenge.Id, nonce);
    }

    /// <summary>
    /// Consome o desafio apresentado (um UPDATE condicional: vale uma vez) e confere a assinatura. Devolve o motivo da
    /// recusa, ou <c>null</c> se a prova vale. O desafio é consumido antes de a assinatura ser conferida: errar custa o
    /// desafio, e quem erra tem a família revogada. Um desafio vencido e nunca usado também tem a assinatura conferida: certa,
    /// o motivo é <see cref="RecoveryDenials.ChallengeExpired"/>, que não revoga; errada, é a de sempre.
    /// </summary>
    public async Task<string?> ConsumeAndVerifyAsync(
        RefreshToken token, RefreshDeviceKey key, ClientInfo client, DateTimeOffset now, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(key);
        ArgumentNullException.ThrowIfNull(client);

        if (DeviceProof.ParseChallenge(client.RecoveryChallenge) is not { } presented || string.IsNullOrWhiteSpace(client.RecoveryProof))
        {
            return RecoveryDenials.NoProof;
        }

        var challenge = await db.RefreshRecoveryChallenges.AsNoTracking()
            .SingleOrDefaultAsync(c => c.Id == presented.Id, cancellationToken);
        if (challenge is null
            || challenge.FamilyId != token.FamilyId
            || challenge.TokenId != token.Id
            || !CryptographicOperations.FixedTimeEquals(challenge.NonceHash, presented.NonceHash))
        {
            return RecoveryDenials.ChallengeInvalid;
        }

        var challengeId = challenge.Id;
        var consumed = await db.RefreshRecoveryChallenges
            .Where(c => c.Id == challengeId && c.ConsumedAt == null && c.ExpiresAt > now)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.ConsumedAt, now), cancellationToken);
        if (consumed != 1 && challenge.ConsumedAt is not null)
        {
            return RecoveryDenials.ChallengeReplayed;
        }

        var message = DeviceProof.Message(token.FamilyId, challenge.Id, presented.Nonce);
        if (!DeviceProof.Verify(key.PublicKey, message, client.RecoveryProof))
        {
            return RecoveryDenials.BadSignature;
        }

        return consumed == 1 ? null : RecoveryDenials.ChallengeExpired;
    }

    /// <summary>Um token vencido: a pessoa ficou sem usar o app, ou a sessão chegou ao teto absoluto da família.</summary>
    public async Task<string> ExpiryReasonAsync(RefreshToken token, RefreshPolicy policy, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(policy);
        var familyId = token.FamilyId;
        var startedAt = await db.RefreshTokens.Where(t => t.FamilyId == familyId).MinAsync(t => t.CreatedAt, cancellationToken);
        return policy.FamilyExpired(token.ExpiresAt, startedAt) ? SessionEndReasons.AbsoluteLimit : SessionEndReasons.Expired;
    }

    /// <summary>
    /// Reuso sem recuperação válida: revoga a família inteira (e as confirmações dela) e audita com o motivo. Quem
    /// apresentou o token não está autenticado: o ator fica nulo e a conta do token é o alvo.
    /// </summary>
    public async Task RevokeFamilyForReuseAsync(
        RefreshToken token, DateTimeOffset now, ClientInfo client, string reason, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(client);

        var familyId = token.FamilyId;
        await db.RefreshTokens
            .Where(t => t.FamilyId == familyId && t.RevokedAt == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(t => t.RevokedAt, now).SetProperty(t => t.RevokedReason, RevokeReasons.Reuse),
                cancellationToken);

        // Sessão possivelmente roubada: nenhuma confirmação dela continua valendo.
        await db.StepUpConfirmations
            .Where(c => c.SessionFamilyId == familyId)
            .ExecuteDeleteAsync(cancellationToken);

        audit.Add(null, AuditEvents.RefreshReuseDetected, client, AuditAboutAccount.Detail(token.UserId, reason));
        await db.SaveChangesAsync(cancellationToken);
    }

    /// <summary>
    /// Sessão possivelmente roubada: o canal direto que ela abriu fecha na hora. Chamado só depois do commit da transação que revogou
    /// a família (e portanto fora da trava dela): o aviso fala com o agente e nunca pode segurar a trava nem se perder num rollback.
    /// </summary>
    public async Task NotifyFamilyRevokedAsync(RefreshToken token)
    {
        ArgumentNullException.ThrowIfNull(token);
        if (access is not null)
        {
            await access.NotifyAsync(new UserAccessChange(token.UserId, UserAccessChangeKind.SessionEnded, token.FamilyId));
        }
    }
}
