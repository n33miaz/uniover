using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// Gives a membership to every account that uses a TV without one (ADR 0043, step b): who follows the default TV becomes a
/// member of it, and the administrator becomes a member of every TV that is not on a PC of their own. Runs at each start, off
/// the request path, because the implicit rules stay on until step d and new accounts can still come in through them.
/// Never brings back an account a person removed, and writes no history, event or notice: nobody did anything.
/// </summary>
internal sealed partial class ImplicitAccessConversion(
    IServiceScopeFactory scopes, IOptions<TvModuleOptions> options, TimeProvider time, ILogger<ImplicitAccessConversion> logger)
    : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        options.Value.ConvertImplicitAccess ? RunAsync(stoppingToken) : Task.CompletedTask;

    /// <summary>One run. A failure is logged by its type only and leaves everything as it was; the next start tries again.</summary>
    internal async Task RunAsync(CancellationToken cancellationToken)
    {
        try
        {
            var created = await ConvertAsync(cancellationToken);
            if (created > 0)
            {
                LogConverted(created);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // The host is stopping.
        }
#pragma warning disable CA1031 // The API must keep running: the implicit rules still give everyone the TVs they use.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogFailed(ex.GetType().Name);
        }
    }

    private async Task<int> ConvertAsync(CancellationToken cancellationToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<TvDbContext>();
        var agents = scope.ServiceProvider.GetRequiredService<IAgentDirectory>();
        var directory = scope.ServiceProvider.GetRequiredService<IAccountRoleDirectory>();

        // The same lock of every change of membership: a second instance waits here and then finds nothing to create.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);

        var tvs = await db.Tvs.AsNoTracking().Select(t => new { t.Id, t.AgentSlug, t.IsDefault }).ToListAsync(cancellationToken);
        if (tvs.Count == 0)
        {
            return 0;
        }

        var accounts = await directory.ListWithModuleAsync(AccessPermissions.TvModule, cancellationToken);
        var members = (await db.TvMembers.AsNoTracking().Select(m => new { m.TvId, m.UserId }).ToListAsync(cancellationToken))
            .Select(m => (m.TvId, m.UserId)).ToHashSet();
        var withMembership = members.Select(m => m.UserId).ToHashSet();
        var optedOut = (await db.TvMemberOptOuts.AsNoTracking().Select(o => o.UserId).ToListAsync(cancellationToken)).ToHashSet();

        // Converted before and no longer a member, or removed by a person: either way somebody took the account out.
        var settled = (await db.TvMemberConversions.AsNoTracking().Select(c => new { c.TvId, c.UserId })
                .Union(db.TvMemberRemovals.AsNoTracking().Select(r => new { r.TvId, r.UserId }))
                .ToListAsync(cancellationToken))
            .Select(s => (s.TvId, s.UserId)).ToHashSet();

        var now = time.GetUtcNow();
        var created = 0;
        foreach (var account in accounts.Where(a => !optedOut.Contains(a.UserId)))
        {
            var followsDefault = !account.IsOwner
                && TvSelectionService.Decide(withMembership.Contains(account.UserId), hasOptOut: false, followsDefault: true) == MemberScope.DefaultTv;
            foreach (var tv in tvs)
            {
                var pair = (tv.Id, account.UserId);
                if (members.Contains(pair) || settled.Contains(pair))
                {
                    continue;
                }

                var usesWithoutMembership = account.IsOwner
                    ? !await agents.WasPairedByAsync(account.UserId, tv.AgentSlug, cancellationToken)
                    : followsDefault && tv.IsDefault;
                if (!usesWithoutMembership)
                {
                    continue;
                }

                var member = TvMember.Create(tv.Id, account.UserId, now);
                db.TvMembers.Add(member);
                db.TvMemberConversions.Add(TvMemberConversion.Of(member));
                created++;
            }
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return created;
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Acesso implícito às TVs convertido em filiação: {Created} criada(s).")]
    private partial void LogConverted(int created);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível converter o acesso implícito às TVs em filiação ({ErrorType}); a próxima partida tenta de novo.")]
    private partial void LogFailed(string errorType);
}
