using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Refresh;

internal sealed record RefreshCommand(string? Secret, ClientInfo Client);

/// <summary>A sessão renovada. <c>DeviceKeyAccepted</c> diz se a chave que veio no pedido passou a ser a da sessão: só então o app a guarda.</summary>
internal sealed record RefreshResponse(
    string AccessToken,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int ExpiresIn,
    bool DeviceKeyAccepted);

internal enum RefreshStatus
{
    Succeeded,

    /// <summary>Token desconhecido, vencido, revogado ou reutilizado: o cliente precisa de um login novo.</summary>
    Unauthenticated,

    /// <summary>O dono pausou a conta: a sessão foi derrubada na pausa e o app mostra só "Acesso pausado".</summary>
    Paused,

    /// <summary>
    /// Duas abas giraram o mesmo token juntas, ou um token já girado voltou sem a prova do aparelho e ela foi pedida: nada sai
    /// daqui, e o cliente tenta de novo pela recuperação (desafio, assinatura, refresh).
    /// </summary>
    Conflict,
}

internal sealed record RefreshResult(
    RefreshStatus Status,
    string? AccessToken = null,
    int ExpiresInSeconds = 0,
    string? RefreshSecret = null,
    TimeSpan RefreshMaxAge = default,
    string? EndReason = null,
    bool DeviceKeyAccepted = false);

/// <summary>
/// Refresh rotativo. Cada uso gira o token dentro da família; um token já girado que reaparece fora da
/// tolerância revoga a família inteira (alguém guardou uma cópia). Única exceção: o mesmo aparelho, com a prova da chave
/// da família sobre um desafio de uso único, recupera o token girado cuja resposta se perdeu (ADRs 0015 e 0037). Quem volta
/// sem desafio nem prova, numa família com chave, recebe antes o pedido da prova, um número limitado de vezes (ADRs 0053 e 0054).
/// </summary>
internal sealed class RefreshHandler(
    IdentityDbContext db,
    RefreshRotation rotation,
    RefreshRecoveryService recovery,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options)
{
    public async Task<RefreshResult> HandleAsync(RefreshCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var policy = options.Value.Refresh;

        var hash = SecretTokens.Hash(command.Secret);
        if (hash is null)
        {
            return new RefreshResult(RefreshStatus.Unauthenticated, EndReason: RecoveryDenials.MissingOrUnknown(command.Secret));
        }

        var token = await db.RefreshTokens.SingleOrDefaultAsync(t => t.TokenHash == hash, cancellationToken);
        if (token is null)
        {
            return new RefreshResult(RefreshStatus.Unauthenticated, EndReason: SessionEndReasons.UnknownToken);
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var familyId = token.FamilyId;

        // Toda rotação e revogação da família (inclusive o "Sair") passa pela mesma trava transacional. Sem ela, o replay
        // pode atualizar os tokens existentes enquanto uma rotação ainda está para inserir o sucessor, deixando esse
        // sucessor ativo.
        await FamilyLock.AcquireAsync(db, familyId, cancellationToken);
        await db.Entry(token).ReloadAsync(cancellationToken);
        if (db.Entry(token).State == EntityState.Detached)
        {
            return new RefreshResult(RefreshStatus.Unauthenticated, EndReason: SessionEndReasons.UnknownToken);
        }

        var now = time.GetUtcNow();

        if (await recovery.EndedByPauseAsync(token, cancellationToken) is { } paused)
        {
            return new RefreshResult(paused ? RefreshStatus.Paused : RefreshStatus.Unauthenticated, EndReason: RevokeReasons.GuestPaused);
        }

        // O token que o cliente apresentou; numa recuperação é o antigo, e `token` passa a ser o sucessor que ele nunca recebeu.
        var presented = token;
        var recovered = false;
        switch (token.Evaluate(now, policy.ReuseGrace))
        {
            case RefreshDecision.Reuse:
                var candidate = await recovery.CheckAsync(token, now, policy, cancellationToken);
                var denial = candidate.Denial;
                if (candidate.Key is not null && await recovery.RequestProofAsync(token, now, policy, command.Client, cancellationToken))
                {
                    await transaction.CommitAsync(cancellationToken);
                    return new RefreshResult(RefreshStatus.Conflict);
                }

                denial ??= await recovery.ConsumeAndVerifyAsync(token, candidate.Key!, command.Client, now, cancellationToken);

                if (denial == RecoveryDenials.ChallengeExpired)
                {
                    // É o aparelho, com a prova certa, que chegou tarde: nada sai daqui, e ele pede outro desafio.
                    return new RefreshResult(RefreshStatus.Conflict);
                }

                if (denial is not null)
                {
                    await recovery.RevokeFamilyForReuseAsync(token, now, command.Client, denial, cancellationToken);
                    await transaction.CommitAsync(cancellationToken);
                    await recovery.NotifyFamilyRevokedAsync(token);
                    return new RefreshResult(RefreshStatus.Unauthenticated, EndReason: token.RevokedReason ?? denial);
                }

                token = candidate.Successor!;
                recovered = true;
                break;
            case RefreshDecision.Conflict:
                return new RefreshResult(RefreshStatus.Conflict);
            case RefreshDecision.Expired:
                return new RefreshResult(
                    RefreshStatus.Unauthenticated, EndReason: await recovery.ExpiryReasonAsync(token, policy, cancellationToken));
        }

        return await rotation.RotateAsync(
            token,
            presented,
            recovered
                ? string.Create(System.Globalization.CultureInfo.InvariantCulture, $"after-{(int)(now - presented.UsedAt!.Value).TotalSeconds}s")
                : null,
            command.Client, now, transaction, cancellationToken);
    }
}
