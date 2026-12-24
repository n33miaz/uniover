using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// Gives a membership, one last time, to every account that uses a TV without one (ADR 0043, step d): who follows the default
/// TV becomes a member of it, and the administrator becomes a member of every TV that is not on a PC of their own. The record
/// that it finished is written in the same transaction, and from then on no start of any instance converts again.
/// Never brings back an account a person removed, and writes no history, event or notice: nobody did anything.
/// <para>
/// The start of the API waits for the first answer, so the rule "own and shared TVs" never serves a request before it: recorded
/// opens <see cref="ImplicitAccessGate"/>; known to be missing and impossible to convert fails the start, and the version already
/// live keeps serving; still unreadable after the attempts of the start opens the API with the gate closed and keeps trying,
/// because it may be recorded already. A database without the TV tables opens the API the same way, but at once.
/// </para>
/// </summary>
internal sealed partial class ImplicitAccessConversion(
    IServiceScopeFactory scopes, ImplicitAccessGate gate, IOptions<TvModuleOptions> options, TimeProvider time,
    ILogger<ImplicitAccessConversion> logger)
    : BackgroundService
{
    /// <summary>The TV tables were missing at the last reading: the next one asks for the table first, which is no error.</summary>
    private bool _notInstalled;

    /// <summary>What one attempt found. Only <see cref="Finished"/> opens the gate.</summary>
    internal enum Outcome
    {
        Finished,

        /// <summary>The record is missing and the conversion failed, or the database refuses the reading for good.</summary>
        Failed,

        /// <summary>The record is missing and the option forbids this start to convert.</summary>
        NotAllowed,

        /// <summary>The table of the record, or its schema, does not exist: the TV part is not installed in this database.</summary>
        NotInstalled,

        /// <summary>The record could not be read: it is not known whether the conversion finished.</summary>
        Unknown,
    }

    public override async Task StartAsync(CancellationToken cancellationToken)
    {
        var settings = options.Value;
        var outcome = await AttemptAsync(cancellationToken);
        for (var attempt = 1; outcome is Outcome.Failed or Outcome.Unknown && attempt < settings.ConversionStartAttempts; attempt++)
        {
            await WaitAsync(settings.ConversionRetry, cancellationToken);
            var again = await AttemptAsync(cancellationToken);
            // Once an attempt failed for a known reason, a database or a table that went away since then does not change it.
            outcome = outcome == Outcome.Failed && again is Outcome.Unknown or Outcome.NotInstalled ? Outcome.Failed : again;
        }

        switch (outcome)
        {
            case Outcome.Failed:
                throw new InvalidOperationException(
                    "The last conversion of implicit TV access failed, and without it some accounts would lose their TVs. The API does not start.");
            case Outcome.NotAllowed:
                throw new InvalidOperationException(
                    "The last conversion of implicit TV access has not run and Modules:Tv:ConvertImplicitAccess is false. Set it to true to start this version.");
            default:
                await base.StartAsync(cancellationToken);
                break;
        }
    }

    /// <summary>Only has work when the start did not find or could not read the record: tries until it is known, with a growing delay.</summary>
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var delay = options.Value.ConversionRetry;
        try
        {
            while (!gate.IsOpen)
            {
                await WaitAsync(delay, stoppingToken);
                await AttemptAsync(stoppingToken);
                delay = delay * 2 < options.Value.ConversionRetryMax ? delay * 2 : options.Value.ConversionRetryMax;
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // The host is stopping.
        }
    }

    /// <summary>One attempt. A failure is logged by its type only and leaves everything as it was.</summary>
    internal async Task<Outcome> AttemptAsync(CancellationToken cancellationToken)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<TvDbContext>();
            if (_notInstalled && !await HasRecordTableAsync(db, cancellationToken))
            {
                LogNotInstalled(LogLevel.Debug, PostgresErrorCodes.UndefinedTable);
                return Outcome.NotInstalled;
            }

            var recorded = await db.TvImplicitAccessEnds.AnyAsync(cancellationToken);
            _notInstalled = false;
            if (recorded)
            {
                gate.Open();
                return Outcome.Finished;
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (SqlStateOf(ex) is PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.InvalidSchemaName)
        {
            var state = SqlStateOf(ex);
            LogNotInstalled(_notInstalled ? LogLevel.Debug : LogLevel.Warning, state);
            _notInstalled = true;
            return Outcome.NotInstalled;
        }
        catch (Exception ex) when (IsPermanent(ex))
        {
            LogFailed(ex.GetType().Name);
            return Outcome.Failed;
        }
#pragma warning disable CA1031 // Any other failure means the same here: it is not known whether the conversion finished.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogUnknown(ex.GetType().Name);
            return Outcome.Unknown;
        }

        if (!options.Value.ConvertImplicitAccess)
        {
            LogNotAllowed();
            return Outcome.NotAllowed;
        }

        try
        {
            var created = await ConvertAsync(cancellationToken);
            gate.Open();
            LogConverted(created);
            return Outcome.Finished;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
#pragma warning disable CA1031 // The caller decides: a start that cannot convert fails, and the loop tries again.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogFailed(ex.GetType().Name);
            return Outcome.Failed;
        }
    }

    /// <summary>
    /// SQLSTATE class 42 except a missing table (for example 42501, no permission): the TV part is installed, the database
    /// refused the reading, and waiting does not change the answer.
    /// </summary>
    private static bool IsPermanent(Exception error) =>
        SqlStateOf(error) is { } state && state != PostgresErrorCodes.UndefinedTable && state.StartsWith("42", StringComparison.Ordinal);

    private static string? SqlStateOf(Exception? error)
    {
        for (; error is not null; error = error.InnerException)
        {
            if (error is PostgresException postgres)
            {
                return postgres.SqlState;
            }
        }

        return null;
    }

    /// <summary>Asks for the table without touching it: reading a missing one would log a database error at every repetition.</summary>
    private static Task<bool> HasRecordTableAsync(TvDbContext db, CancellationToken cancellationToken)
    {
        var table = db.Model.FindEntityType(typeof(TvImplicitAccessEnd))!.GetSchemaQualifiedTableName();
        return db.Database.SqlQuery<bool>($"SELECT to_regclass({table}) IS NOT NULL AS \"Value\"").SingleAsync(cancellationToken);
    }

    /// <summary>The real clock on purpose: the start would hang on a clock that only moves when told to.</summary>
    private static Task WaitAsync(TimeSpan delay, CancellationToken cancellationToken) =>
        Task.Delay(delay, TimeProvider.System, cancellationToken);

    private async Task<int> ConvertAsync(CancellationToken cancellationToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<TvDbContext>();
        var agents = scope.ServiceProvider.GetRequiredService<IAgentDirectory>();
        var directory = scope.ServiceProvider.GetRequiredService<IAccountRoleDirectory>();

        // The same lock of every change of membership: a second instance waits here and then finds nothing to create.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);

        if (await db.TvImplicitAccessEnds.AnyAsync(cancellationToken))
        {
            return 0;
        }

        // Recorded also with no TV or no account: otherwise a new installation would convert at some later start.
        var now = time.GetUtcNow();
        db.TvImplicitAccessEnds.Add(TvImplicitAccessEnd.At(now));

        // A TV without a PC never had implicit access: it was born with an owner.
        var tvs = await db.Tvs.AsNoTracking().Where(t => t.AgentSlug != null).Select(t => new { t.Id, AgentSlug = t.AgentSlug!, t.IsDefault }).ToListAsync(cancellationToken);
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

        var created = new List<TvMember>();
        foreach (var account in accounts)
        {
            // The rule that ends here: an account with the TV module and no membership used the default TV, unless it had the mark.
            // The mark is only about the default TV: the administrator saw the others by the role, and for them only "settled" counts.
            // An invite with a list of TVs already says what is shared: its delivery may be pending, or be made by the previous version.
            var followsDefault = !account.IsOwner && !account.InvitedWithTvs && !withMembership.Contains(account.UserId) && !optedOut.Contains(account.UserId);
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

                var member = TvMember.Create(tv.Id, account.UserId, now, TvMemberSources.Conversion);
                db.TvMembers.Add(member);
                db.TvMemberConversions.Add(TvMemberConversion.Of(member));
                created.Add(member);
            }
        }

        TvMembershipLedger.Record(db, TvCommandNames.MemberAdd, created, actor: null, client: null, now);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return created.Count;
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Última conversão do acesso implícito às TVs concluída: {Created} filiação(ões) criada(s).")]
    private partial void LogConverted(int created);

    [LoggerMessage(Level = LogLevel.Error, Message = "Não foi possível converter o acesso implícito às TVs em filiação ({ErrorType}).")]
    private partial void LogFailed(string errorType);

    [LoggerMessage(Message = "As tabelas da TV não existem neste banco ({SqlState}): as rotas da TV respondem 503 até elas aparecerem.")]
    private partial void LogNotInstalled(LogLevel level, string? sqlState);

    [LoggerMessage(Level = LogLevel.Error, Message = "A última conversão do acesso implícito às TVs não foi feita e Modules:Tv:ConvertImplicitAccess está desligada: as rotas da TV não respondem.")]
    private partial void LogNotAllowed();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível saber se a última conversão do acesso implícito às TVs terminou ({ErrorType}): as rotas da TV respondem 503 até a próxima tentativa.")]
    private partial void LogUnknown(string errorType);
}
