using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Features.AcceptGuestInvite;

internal sealed record AcceptGuestInviteRequest(string? Token, string? Email, string? Password);

internal sealed record AcceptGuestInviteCommand(string Token, string Email, string Password, ClientInfo Client);

internal enum AcceptGuestInviteStatus
{
    Succeeded,

    /// <summary>Desconhecido, vencido, usado ou revogado: o cliente não fica sabendo qual.</summary>
    InvalidInvite,

    /// <summary>O e-mail já é de outra conta; o convite continua valendo para uma nova tentativa.</summary>
    EmailUnavailable,
}

internal sealed record AcceptGuestInviteResult(
    AcceptGuestInviteStatus Status,
    string? AccessToken = null,
    int ExpiresInSeconds = 0,
    string? RefreshSecret = null,
    TimeSpan RefreshMaxAge = default);

/// <summary>
/// Aceita um convite: quem recebeu o link define o e-mail e a própria senha (o dono nunca a conhece) e já sai com a
/// sessão aberta, como num login. Uso único garantido pelo banco: o convite é reivindicado por um UPDATE condicional
/// dentro da mesma transação que cria a conta, então dois aceites ao mesmo tempo geram uma conta só.
/// </summary>
internal sealed class AcceptGuestInviteHandler(
    IdentityDbContext db,
    PasswordService passwords,
    AccessTokenIssuer tokens,
    LoginAuditWriter audit,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options,
    IEventBus events)
{
    public async Task<AcceptGuestInviteResult> HandleAsync(AcceptGuestInviteCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var settings = options.Value;

        // O convite é conferido ANTES do hash da senha (caro): quem chuta segredos não faz o servidor gastar CPU de PBKDF2.
        var tokenHash = SecretTokens.Hash(command.Token);
        if (tokenHash is null)
        {
            return new AcceptGuestInviteResult(AcceptGuestInviteStatus.InvalidInvite);
        }

        var invite = await db.GuestInvites.AsNoTracking().SingleOrDefaultAsync(i => i.TokenHash == tokenHash, cancellationToken);
        if (invite is null || invite.StatusAt(time.GetUtcNow()) != InviteStatus.Pending)
        {
            return new AcceptGuestInviteResult(AcceptGuestInviteStatus.InvalidInvite);
        }

        // As permissões do convite entram na conta como estão, mas só se ainda passam nas regras (uma lista adulterada no
        // banco, ou com permissão que já saiu do catálogo, não vira conta). Falha fechada, igual a um convite inválido.
        var permissions = PermissionRules.Validate(invite.Permissions);
        if (!permissions.IsValid)
        {
            return new AcceptGuestInviteResult(AcceptGuestInviteStatus.InvalidInvite);
        }

        // Before the transaction, so no row is held meanwhile.
        var (userId, passwordHash) = (IdGenerator.NewId(), passwords.Hash(command.Password));

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // An administrator who lost the power, or a permission of the list, gives nothing any more: their link dies with it. The
        // owner always may, and an account that no longer exists keeps what it left, as before. Before the invite is claimed: whoever
        // takes the power away locks the account and then the invites, and the lock taken here keeps the answer true until the commit.
        if (await db.Users.AnyAsync(u => u.Id == invite.CreatedBy, cancellationToken)
            && !await PeopleAuthority.MayGiveAsync(db, invite.CreatedBy, permissions.Permissions, cancellationToken))
        {
            return new AcceptGuestInviteResult(AcceptGuestInviteStatus.InvalidInvite);
        }

        // The clock is read under the lock of the invite, the last one waited for: the hash and the waits may outlast the invite.
        var inviteId = invite.Id;
        await db.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.guest_invites WHERE id = {inviteId} FOR UPDATE", cancellationToken);
        var now = time.GetUtcNow();

        // Quem encontra o convite ainda livre o reivindica; o outro, ao reavaliar a condição, encontra zero linhas.
        var claimed = await db.GuestInvites
            .Where(i => i.Id == inviteId && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now)
            .ExecuteUpdateAsync(
                s => s.SetProperty(i => i.UsedAt, now).SetProperty(i => i.UsedBy, userId),
                cancellationToken);
        if (claimed != 1)
        {
            return new AcceptGuestInviteResult(AcceptGuestInviteStatus.InvalidInvite);
        }

        // Sem commit nas saídas abaixo: a transação desfaz a reivindicação e o convite segue valendo.
        var user = User.CreateGuest(userId, command.Email, invite.Label, passwordHash, now);
        var email = user.Email;
        if (await db.Users.AnyAsync(u => u.Email == email, cancellationToken))
        {
            return new AcceptGuestInviteResult(AcceptGuestInviteStatus.EmailUnavailable);
        }

        db.Users.Add(user);

        // As concessões nascem na MESMA transação da conta e da marca de uso do convite: nunca existe uma conta sem as
        // permissões que o convite prometia, nem permissões sem a conta.
        db.UserGrants.AddRange(permissions.Permissions.Select(p => UserGrant.Create(user.Id, p, invite.CreatedBy, now)));
        var session = await NewSession.AddAsync(db, tokens, settings, user, command.Client, now, cancellationToken);
        audit.Add(user.Id, AuditEvents.GuestInviteAccepted, command.Client, inviteId.ToString("N"));
        audit.Add(user.Id, AuditEvents.LoginSucceeded, command.Client);

        // Os módulos do convite saem na outbox, na MESMA transação da conta: cada módulo decide o vínculo (a TV passa a seguir a TV
        // padrão). Uma conta nova não herda nada compartilhado sem esse aviso, então ele não pode se perder.
        var modules = permissions.Permissions.Where(p => p.StartsWith("module:", StringComparison.Ordinal)).ToList();
        if (modules.Count > 0)
        {
            await events.PublishAsync(new GuestModulesGranted(IdGenerator.NewId(), now, user.Id, modules), cancellationToken);
        }

        // The TVs of the invite leave the same way: the account never exists without the notice, and the TV module, which checks
        // again whose they are, gets it repeated until it works.
        if (invite.TvIds.Length > 0 && GuestInvite.GrantsTvModule(permissions.Permissions))
        {
            await events.PublishAsync(
                new GuestInviteTvsShared(IdGenerator.NewId(), now, user.Id, invite.CreatedBy, invite.TvIds), cancellationToken);
        }

        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            // Outro aceite criou a mesma conta entre a conferência e a gravação.
            return new AcceptGuestInviteResult(AcceptGuestInviteStatus.EmailUnavailable);
        }

        await transaction.CommitAsync(cancellationToken);

        return new AcceptGuestInviteResult(
            AcceptGuestInviteStatus.Succeeded, session.AccessToken, session.ExpiresInSeconds, session.RefreshSecret, session.RefreshMaxAge);
    }
}
