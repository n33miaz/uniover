using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.Modules.Tv.Contracts;

namespace UniOver.Modules.Identity.Features.CreateGuestInvite;

/// <param name="DisplayName">O nome que o dono dá ao convidado (vira o nome inicial da conta).</param>
/// <param name="Permissions">O que a pessoa poderá fazer. Ausente = o modelo "só controle da TV"; presente, precisa passar nas regras de permissão.</param>
/// <param name="TvIds">TVs of who invites to share with the new account. Absent or empty = none; repeated ids count once.</param>
internal sealed record CreateGuestInviteRequest(
    string? DisplayName, IReadOnlyList<string>? Permissions = null, IReadOnlyList<Guid>? TvIds = null);

/// <param name="Permissions">Já conferidas e normalizadas.</param>
/// <param name="TvIds">Without repetition and within the limit; the handler checks whose they are.</param>
internal sealed record CreateGuestInviteCommand(
    Guid OwnerId, string DisplayName, IReadOnlyList<string> Permissions, IReadOnlyList<Guid> TvIds, ClientInfo Client);

/// <param name="Token">O segredo do link: aparece só aqui, uma vez. O banco guarda apenas o hash dele.</param>
internal sealed record CreateGuestInviteResponse(
    Guid Id, string DisplayName, IReadOnlyList<string> Permissions, string Token, DateTimeOffset ExpiresAt);

internal enum CreateGuestInviteStatus
{
    Created,
    TooManyInvites,

    /// <summary>At least one TV is not of who invites: of another account, removed or unknown, without saying which.</summary>
    TvUnavailable,

    /// <summary>The invite gives a permission that who invites does not have.</summary>
    PermissionNotHeld,
}

internal sealed record CreateGuestInviteResult(CreateGuestInviteStatus Status, CreateGuestInviteResponse? Invite = null);

internal sealed class CreateGuestInviteHandler(
    IdentityDbContext db,
    LoginAuditWriter audit,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options,
    ITvOwnership tvs)
{
    public async Task<CreateGuestInviteResult> HandleAsync(CreateGuestInviteCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var settings = options.Value;
        var now = time.GetUtcNow();

        // The authority is read under a shared lock of the account that invites, kept until the commit: whoever takes the power away
        // either waits and withdraws this invite too, or finishes first and the invite is refused.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        if (!await PeopleAuthority.MayGiveAsync(db, command.OwnerId, command.Permissions, cancellationToken))
        {
            return new CreateGuestInviteResult(CreateGuestInviteStatus.PermissionNotHeld);
        }

        var pending = await db.GuestInvites.CountAsync(
            i => i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now, cancellationToken);
        if (pending >= settings.MaxPendingGuestInvites)
        {
            return new CreateGuestInviteResult(CreateGuestInviteStatus.TooManyInvites);
        }

        if (command.TvIds.Count > 0
            && (await tvs.OwnedAmongAsync(command.OwnerId, command.TvIds, cancellationToken)).Count != command.TvIds.Count)
        {
            return new CreateGuestInviteResult(CreateGuestInviteStatus.TvUnavailable);
        }

        var (secret, hash) = SecretTokens.Generate();
        var invite = GuestInvite.Create(
            command.OwnerId, command.DisplayName, hash, now, settings.GuestInviteLifetime, command.Permissions, command.TvIds);
        db.GuestInvites.Add(invite);

        // Na auditoria vão o id do convite e a lista de permissões (não é dado sensível); o segredo e o nome do convidado ficam de fora.
        audit.Add(command.OwnerId, AuditEvents.GuestInviteCreated, command.Client, InviteAuditDetail(invite));
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return new CreateGuestInviteResult(
            CreateGuestInviteStatus.Created,
            new CreateGuestInviteResponse(invite.Id, invite.Label, [.. invite.Permissions], secret, invite.ExpiresAt));
    }

    /// <summary>
    /// <c>id|perm1,perm2,...</c>, com <c>,tvs=N</c> no fim quando o convite compartilha TVs (só a quantidade). A coluna de detalhe trunca em 200 caracteres: o id (32) mais o catálogo inteiro cabe com
    /// folga, e um teste vigia isso para uma permissão nova não ser cortada em silêncio.
    /// </summary>
    internal static string InviteAuditDetail(GuestInvite invite) =>
        $"{invite.Id:N}|{string.Join(',', invite.Permissions)}{(invite.TvIds.Length > 0 ? $",tvs={invite.TvIds.Length}" : string.Empty)}";
}
