using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Households;
using UniOver.Modules.Identity.Features.ListGuests;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Features.SetGuestPermissions;

/// <param name="Permissions">A lista COMPLETA desejada: o que não está nela deixa de valer, o que está e faltava passa a valer.</param>
internal sealed record SetGuestPermissionsRequest(IReadOnlyList<string>? Permissions);

internal enum SetGuestPermissionsStatus
{
    Updated,

    /// <summary>Não há convidado com esse id (o id do dono também cai aqui: o dono não tem concessões).</summary>
    NotFound,

    /// <summary>O acesso do convidado foi revogado: não há o que conceder.</summary>
    Revoked,

    /// <summary>Outra mudança de permissão na mesma conta venceu a corrida.</summary>
    Conflict,

    /// <summary>A lista fica fora das regras mesmo depois de olhar o que está gravado (ver <see cref="PermissionRules.ValidateEdit"/>).</summary>
    Invalid,

    /// <summary>The account is not for who asks (see <see cref="PersonAccess.Protected"/>).</summary>
    Protected,

    /// <summary>The list gives a permission that who asks does not have.</summary>
    NotHeld,
}

internal sealed record SetGuestPermissionsResult(
    SetGuestPermissionsStatus Status, GuestSummary? Guest = null, IReadOnlyList<string>? Errors = null);

internal sealed class SetGuestPermissionsHandler(
    IdentityDbContext db, LoginAuditWriter audit, AccessGrantsService grants, TimeProvider time,
    IEventBus events, HouseholdService households, UserAccessNotifier? access = null)
{
    /// <param name="permissions">
    /// A lista pedida. É conferida aqui por <see cref="PermissionRules.ValidateEdit"/>, com as concessões lidas sob a trava da
    /// conta: a revogação de uma página antiga depende do que está gravado, e ler antes da trava abriria uma corrida.
    /// </param>
    public async Task<SetGuestPermissionsResult> HandleAsync(
        Guid ownerId,
        Guid guestId,
        IReadOnlyCollection<string?> permissions,
        ClientInfo client,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(permissions);
        ArgumentNullException.ThrowIfNull(client);

        var now = time.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // A linha da conta serializa substituições concorrentes da lista completa de concessões.
        // Depois de esperar pela trava, a próxima leitura das concessões vê o commit anterior.
        var account = await db.Users
            .FromSqlInterpolated($"SELECT * FROM identity.users WHERE id = {guestId} AND role = {AccountRoles.Guest} FOR UPDATE")
            .AsNoTracking()
            .SingleOrDefaultAsync(cancellationToken);
        if (await PeopleAuthority.CheckAsync(db, ownerId, account, cancellationToken) is var reach && reach != PersonAccess.Allowed)
        {
            return new SetGuestPermissionsResult(
                reach == PersonAccess.Protected ? SetGuestPermissionsStatus.Protected : SetGuestPermissionsStatus.NotFound);
        }

        if (account!.DisabledAt is not null)
        {
            return new SetGuestPermissionsResult(SetGuestPermissionsStatus.Revoked);
        }

        var current = await db.UserGrants.Where(g => g.UserId == guestId).ToListAsync(cancellationToken);
        var checkedPermissions = PermissionRules.ValidateEdit(permissions, [.. current.Select(g => g.Permission)]);
        if (!checkedPermissions.IsValid)
        {
            return new SetGuestPermissionsResult(SetGuestPermissionsStatus.Invalid, Errors: checkedPermissions.Errors);
        }

        var wanted = checkedPermissions.Permissions.ToHashSet(StringComparer.Ordinal);
        var removed = current.Where(g => !wanted.Contains(g.Permission)).ToList();
        var added = wanted.Where(p => current.All(g => g.Permission != p)).ToList();

        // What the person already had may stay, whoever gave it; only what enters now has to be of who gives it.
        if (added.Count > 0 && !await PeopleAuthority.MayGiveAsync(db, ownerId, added, cancellationToken))
        {
            return new SetGuestPermissionsResult(SetGuestPermissionsStatus.NotHeld);
        }

        if (removed.Count > 0 || added.Count > 0)
        {
            db.UserGrants.RemoveRange(removed);
            db.UserGrants.AddRange(added.Select(p => UserGrant.Create(guestId, p, ownerId, now)));

            // O que entrou e o que saiu, sem nome nem e-mail da pessoa: só o id da conta e os identificadores do catálogo.
            audit.Add(ownerId, AuditEvents.PermissionsChanged, client, ChangeAuditDetail(guestId, added, removed.Select(g => g.Permission)));

            // Módulo que entrou agora vai na outbox, na mesma transação da concessão: é o mesmo aviso do aceite do convite, e
            // cada módulo decide o vínculo (a TV passa a seguir a TV padrão).
            var modulesAdded = added.Where(p => p.StartsWith("module:", StringComparison.Ordinal)).Order(StringComparer.Ordinal).ToList();
            if (modulesAdded.Count > 0)
            {
                await events.PublishAsync(new GuestModulesGranted(IdGenerator.NewId(), now, guestId, modulesAdded), cancellationToken);
            }

            try
            {
                await db.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
            {
                // Duas edições ao mesmo tempo tentaram conceder a mesma permissão: a segunda desiste e o dono repete.
                return new SetGuestPermissionsResult(SetGuestPermissionsStatus.Conflict);
            }
        }

        await transaction.CommitAsync(cancellationToken);

        // Só depois do commit: nesta instância a mudança vale na hora; em outra, em até o prazo do cache (30 s).
        grants.Invalidate(guestId);
        if (removed.Count > 0 || added.Count > 0)
        {
            // Nobody gives what is not in their account: the family of the person gains and loses with it.
            await households.TellFamilyOfAsync(guestId, cancellationToken);
        }

        if (access is not null)
        {
            // Quem perdeu um módulo perde também o que ele abriu (o canal direto do controle do PC, por exemplo).
            foreach (var grant in removed.Where(g => g.Permission.StartsWith("module:", StringComparison.Ordinal)))
            {
                await access.NotifyAsync(
                    new UserAccessChange(guestId, UserAccessChangeKind.ModuleRemoved, Module: grant.Permission));
            }

            // Perder a permissão de controlar a TV, de ver a tela do PC ou de trocar arquivos com ele (sem perder o módulo) também fecha
            // o escopo dela no canal direto.
            foreach (var grant in removed.Where(g =>
                g.Permission is AccessPermissions.TvControl or AccessPermissions.PcScreen or AccessPermissions.PcFiles))
            {
                await access.NotifyAsync(
                    new UserAccessChange(guestId, UserAccessChangeKind.PermissionRemoved, Permission: grant.Permission));
            }
        }

        var summary = new GuestSummary(
            account.Id, account.DisplayName, account.Email, account.CreatedAt, account.DisabledAt, account.PausedAt, PermissionRules.Effective(wanted),
            account.IsPeopleManager);
        return new SetGuestPermissionsResult(SetGuestPermissionsStatus.Updated, summary);
    }

    /// <summary>
    /// <c>id|+entrou,entrou|-saiu</c>. Cabe nos 200 caracteres do detalhe mesmo com o catálogo inteiro (um teste vigia),
    /// então a trilha nunca é cortada em silêncio.
    /// </summary>
    internal static string ChangeAuditDetail(Guid guestId, IEnumerable<string> added, IEnumerable<string> removed) =>
        $"{guestId:N}|+{string.Join(',', added.Order(StringComparer.Ordinal))}|-{string.Join(',', removed.Order(StringComparer.Ordinal))}";
}

internal static class SetGuestPermissionsEndpoint
{
    /// <summary>O dono ou quem administra pessoas, com a confirmação da passkey: mudar permissões concede ou amplia acesso.</summary>
    public static void MapSetGuestPermissions(this IEndpointRouteBuilder group) =>
        group.MapPut("/guests/{id:guid}/permissions", HandleAsync)
            .RequireAuthorization(StepUp.Policy(StepUpActions.PermissionsChange))
            .RequireRateLimiting(RateLimitPolicies.Login)
            .RequireIdempotency<IdentityDbContext>()
            .Produces<GuestSummary>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        Guid id,
        HttpContext http,
        ICurrentUser current,
        SetGuestPermissionsRequest? request,
        SetGuestPermissionsHandler handler,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        // A conferência sem o que está gravado já responde quase tudo; só a falta do controle do PC pode ser a página antiga
        // revogando, e isso o handler decide com as concessões lidas sob a trava.
        var permissions = PermissionRules.Validate(request?.Permissions);
        if (!permissions.IsValid && !PermissionRules.MayBeRevocationFromOlderPage(permissions))
        {
            return IdentityProblems.InvalidPermissions(permissions.Errors);
        }

        var result = await handler.HandleAsync(userId, id, request?.Permissions ?? [], ClientInfo.From(http), cancellationToken);
        return result.Status switch
        {
            SetGuestPermissionsStatus.Updated => TypedResults.Ok(result.Guest),
            SetGuestPermissionsStatus.Revoked => IdentityProblems.GuestRevoked(),
            SetGuestPermissionsStatus.Protected => IdentityProblems.PersonProtected(),
            SetGuestPermissionsStatus.NotHeld => IdentityProblems.PermissionNotHeld(),
            SetGuestPermissionsStatus.Conflict => IdentityProblems.PermissionsConflict(),
            SetGuestPermissionsStatus.Invalid => IdentityProblems.InvalidPermissions(result.Errors ?? []),
            _ => TypedResults.NotFound(),
        };
    }
}
