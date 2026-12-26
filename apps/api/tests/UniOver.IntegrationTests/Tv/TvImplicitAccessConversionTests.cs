using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.PowerSchedule;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The last conversion of implicit access into memberships (ADR 0043, step d): nobody gains or loses a TV, nothing a person removed
/// comes back, and what it created can be undone exactly.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvImplicitAccessConversionTests(PostgresFixture postgres)
{
    /// <summary>The undo written in ADR 0043, word for word.</summary>
    private const string Undo =
        "WITH c AS (DELETE FROM tv.tv_member_conversions RETURNING *) DELETE FROM tv.tv_members m USING c " +
        "WHERE (m.tv_id, m.user_id, m.added_at) = (c.tv_id, c.user_id, c.created_at);";

    private static readonly string[] TvOnly = ["module:tv", "tv:control"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>The administrator has the default TV on their own PC; another person has a TV on theirs.</summary>
    private sealed record Home(Guid Administrator, Guid DefaultTv, Guid Neighbour, Guid NeighbourTv, GuestSession Owner);

    private static async Task<Home> HomeAsync(TvApp app)
    {
        Guid administrator;
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            administrator = await devices.Agents.Where(a => a.Slug == TvApp.AgentSlug).Select(a => a.PairedBy).SingleAsync(Ct);
        }

        var neighbour = await app.NewGuestAsync("Vizinha", TvOnly, 41);
        var tv = await AddTvAsync(app, neighbour.UserId, "PC da Vizinha");
        await using var db = app.Db();
        var defaultTv = await db.Tvs.Where(t => t.IsDefault).Select(t => t.Id).SingleAsync(Ct);
        return new Home(administrator, defaultTv, neighbour.UserId, tv, neighbour);
    }

    private static async Task<Guid> AddTvAsync(TvApp app, Guid personId, string pcName)
    {
        var pc = await app.PairAsync(pcName);
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            await devices.Agents.Where(a => a.Slug == pc.Slug).ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, personId), Ct);
        }

        await using var db = app.Db();
        var tv = ConfiguredTv.Create(null, pc.Slug, false, personId, app.Time.GetUtcNow());
        db.Tvs.Add(tv);
        db.TvMembers.Add(TvMember.Create(tv.Id, personId, app.Time.GetUtcNow()));
        await db.SaveChangesAsync(Ct);
        return tv.Id;
    }

    private static Task<ImplicitAccessConversion.Outcome> AttemptAsync(IServiceProvider services) => TvApp.ConversionOf(services).AttemptAsync(Ct);

    private static Task ForgetAsync(TvApp app) => app.ExecuteSqlAsync("DELETE FROM tv.tv_implicit_access_end");

    private static async Task<HashSet<(Guid Tv, Guid User)>> MembersAsync(TvApp app)
    {
        await using var db = app.Db();
        return [.. (await db.TvMembers.AsNoTracking().ToListAsync(Ct)).Select(m => (m.TvId, m.UserId))];
    }

    private static async Task<Dictionary<Guid, List<Guid>>> AccessAsync(TvApp app)
    {
        List<Guid> people;
        await using (var identity = app.Identity())
        {
            people = await identity.Users.Select(u => u.Id).ToListAsync(Ct);
        }

        using var response = await app.GetAsync("/api/v1/tv/tvs/access?" + string.Join('&', people.Select(id => $"userId={id}")));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().ToDictionary(
            p => p.GetProperty("userId").GetGuid(),
            p => p.GetProperty("tvIds").EnumerateArray().Select(id => id.GetGuid()).ToList());
    }

    private static async Task ReplaceMembersAsync(TvApp app, VirtualAuthenticator passkey, Guid tv, params Guid[] members)
    {
        await app.ConfirmOwnerActionAsync(passkey, "tv.bind-agent");
        using var response = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{tv}/members", new { userIds = members });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    /// <summary>The neighbour changes who has a TV of theirs; nobody else can, the administrator included.</summary>
    private static async Task ReplaceMembersByNeighbourAsync(TvApp app, Home home, Guid tv, params Guid[] members)
    {
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, home.Owner);
        using var response = await app.SendAsync(
            HttpMethod.Put, $"/api/v1/tv/tvs/{tv}/members", new { userIds = members }, home.Owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static async Task<VirtualAuthenticator> PasskeyAsync(TvApp app)
    {
        var passkey = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(passkey);
        return passkey;
    }

    [Fact]
    public async Task Conversion_KeepsTheAccessOfEveryAccount_AndLeavesNoTraceOfAPerson()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var follower = await app.NewGuestAsync("Segue a padrao", TvOnly, 42);
        var paused = await app.NewGuestAsync("Pausada", TvOnly, 43);
        var disabled = await app.NewGuestAsync("Revogada", TvOnly, 44);
        var removed = await app.NewGuestAsync("Retirada", TvOnly, 45);
        var noModule = await app.NewGuestAsync("Sem TV", ["module:training"], 46);
        await app.ExecuteSqlAsync($"UPDATE identity.users SET paused_at = now() WHERE id = '{paused.UserId}'");
        await app.ExecuteSqlAsync($"UPDATE identity.users SET disabled_at = now() WHERE id = '{disabled.UserId}'");
        await app.ExecuteSqlAsync($"INSERT INTO tv.tv_member_optouts (user_id, created_at) VALUES ('{removed.UserId}', now())");
        var membersBefore = await MembersAsync(app);
        await using var db = app.Db();
        var history = await db.CommandAudit.CountAsync(Ct);
        var messages = await db.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM tv.outbox_messages").SingleAsync(Ct);

        await app.ConvertImplicitAccessAsync();

        // What each kind of account saw under the implicit rules.
        var after = await AccessAsync(app);
        after[follower.UserId].Should().Equal(home.DefaultTv);
        after[paused.UserId].Should().Equal(home.DefaultTv);
        after[home.Administrator].Should().BeEquivalentTo([home.DefaultTv, home.NeighbourTv]);
        after[home.Neighbour].Should().Equal(home.NeighbourTv);
        after[removed.UserId].Should().BeEmpty();
        after[noModule.UserId].Should().BeEmpty();
        (await MembersAsync(app)).Except(membersBefore).Should().BeEquivalentTo(
            [(home.DefaultTv, follower.UserId), (home.DefaultTv, paused.UserId), (home.NeighbourTv, home.Administrator)],
            "a removed, a disabled and a module-less account get nothing, and the administrator already owns the default TV");
        var recorded = await db.CommandAudit.AsNoTracking().OrderBy(a => a.OccurredAt).ThenBy(a => a.Id).Skip(history).ToListAsync(Ct);
        recorded.Should().HaveCount(3).And.OnlyContain(
            a => a.Command == TvCommandNames.MemberAdd && a.UserId == Guid.Empty && a.Ip == null && a.UserAgent == null,
            "one entry per membership created, and none says that a person did it");
        (await db.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM tv.outbox_messages").SingleAsync(Ct)).Should().Be(messages);
    }


    [Fact]
    public async Task ARestart_AfterTheLastConversion_CreatesNothing_ForANewTvOrANewAccount()
    {
        // The start of this host recorded it on a database with no TV.
        await using var app = await TvApp.StartAsync(postgres);
        await using var db = app.Db();
        var recorded = await db.TvImplicitAccessEnds.AsNoTracking().SingleAsync(Ct);
        var home = await HomeAsync(app);
        var newcomer = await app.NewGuestAsync("Nova", TvOnly, 42);
        app.Time.Advance(TimeSpan.FromMinutes(5));

        await using var next = app.SecondInstance();
        _ = next.Services;

        (await MembersAsync(app)).Should().NotContain(m => m.User == newcomer.UserId).And.NotContain((home.NeighbourTv, home.Administrator));
        (await db.TvMemberConversions.AnyAsync(Ct)).Should().BeFalse();
        (await db.TvImplicitAccessEnds.AsNoTracking().SingleAsync(Ct)).FinishedAt.Should().Be(recorded.FinishedAt);
    }

    [Fact]
    public async Task AccountWithTheMarkOfRemoval_StaysOut_TheAdministratorIncluded()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var guest = await app.NewGuestAsync("Retirada", TvOnly, 42);
        using var passkey = await PasskeyAsync(app);
        await app.ConvertImplicitAccessAsync();
        await ReplaceMembersAsync(app, passkey, home.DefaultTv);
        await ReplaceMembersByNeighbourAsync(app, home, home.NeighbourTv, home.Neighbour);
        await using var db = app.Db();
        (await db.TvMemberOptOuts.Select(o => o.UserId).ToListAsync(Ct)).Should().BeEquivalentTo([guest.UserId, home.Administrator]);

        await app.ConvertImplicitAccessAsync();

        (await MembersAsync(app)).Should().BeEquivalentTo([(home.NeighbourTv, home.Neighbour)]);
    }

    [Fact]
    public async Task AdministratorRemovedFromOneOfSeveralTvs_IsNotBroughtBack_EvenWhenAddedByHand()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var other = await AddTvAsync(app, home.Neighbour, "PC do Quarto");
        // Added by hand before any run: no record of a conversion tells this removal from "never had one".
        await using (var add = app.Db())
        {
            add.TvMembers.AddRange(new[] { home.NeighbourTv, other }.Select(tv => TvMember.Create(tv, home.Administrator, app.Time.GetUtcNow())));
            await add.SaveChangesAsync(Ct);
        }

        await ReplaceMembersByNeighbourAsync(app, home, other, home.Neighbour);
        await using var db = app.Db();
        (await db.TvMemberOptOuts.AnyAsync(Ct)).Should().BeFalse("the account still has another TV, so there is no mark");

        await app.ConvertImplicitAccessAsync();

        (await MembersAsync(app)).Should().Contain((home.NeighbourTv, home.Administrator)).And.NotContain((other, home.Administrator));
    }

    [Fact]
    public async Task AdministratorWithTheMark_KeepsTheOtherTvs_AndAGuestWithTheMarkGetsNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var other = await AddTvAsync(app, home.Neighbour, "PC do Quarto");
        var guest = await app.NewHouseGuestAsync("Retirada", TvOnly, 42);
        using var passkey = await PasskeyAsync(app);
        await using (var add = app.Db())
        {
            add.TvMembers.Add(TvMember.Create(home.NeighbourTv, home.Administrator, app.Time.GetUtcNow()));
            await add.SaveChangesAsync(Ct);
        }

        // Each leaves the only TV they had a membership in, so each gets the mark.
        await ReplaceMembersByNeighbourAsync(app, home, home.NeighbourTv, home.Neighbour);
        await ReplaceMembersAsync(app, passkey, home.DefaultTv);
        await using var db = app.Db();
        (await db.TvMemberOptOuts.Select(o => o.UserId).ToListAsync(Ct)).Should().BeEquivalentTo([guest.UserId, home.Administrator]);

        await app.ConvertImplicitAccessAsync();

        (await MembersAsync(app)).Should().BeEquivalentTo(
            [(home.NeighbourTv, home.Neighbour), (other, home.Neighbour), (other, home.Administrator)],
            "the mark is about the default TV, and the administrator saw the other one by the role");
    }

    [Fact]
    public async Task TwoRunsAtTheSameTime_LeaveOneMembership()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        await using var second = app.SecondInstance();
        // Up before the record is forgotten: its own start would convert, and wait for the lock held below.
        _ = second.Services;
        var follower = await app.NewGuestAsync("Segue a padrao", TvOnly, 42);

        await ForgetAsync(app);

        // Both are held at the lock and let go together: neither can finish before the other starts.
        await using (var gate = app.Db())
        {
            await using var hold = await gate.Database.BeginTransactionAsync(Ct);
            await TvMembershipLedger.LockAsync(gate, Ct);
            var runs = Task.WhenAll(AttemptAsync(app.Services), AttemptAsync(second.Services));
            await TvApp.WaitUntilAsync(
                async () => await gate.Database.SqlQuery<int>(
                    $"SELECT count(*)::int AS \"Value\" FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())")
                    .SingleAsync(Ct) == 2,
                "both runs waiting");
            await hold.CommitAsync(Ct);
            (await runs).Should().AllBeEquivalentTo(ImplicitAccessConversion.Outcome.Finished);
        }

        await using var db = app.Db();
        (await db.TvMemberConversions.Select(c => new { c.TvId, c.UserId }).ToListAsync(Ct)).Should().BeEquivalentTo(
            [new { TvId = home.DefaultTv, follower.UserId }, new { TvId = home.NeighbourTv, UserId = home.Administrator }]);
        (await db.TvImplicitAccessEnds.CountAsync(Ct)).Should().Be(1);
        app.Logs.Lines.Should().NotContain(line => line.Contains("Não foi possível converter", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Undo_RemovesOnlyWhatWasRecorded_AndCreatesNoMark()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var follower = await app.NewGuestAsync("Segue a padrao", TvOnly, 42);
        var readded = await app.NewGuestAsync("Saiu e voltou", TvOnly, 43);
        using var passkey = await PasskeyAsync(app);
        await app.ConvertImplicitAccessAsync();
        await ReplaceMembersAsync(app, passkey, home.DefaultTv, follower.UserId);
        app.Time.Advance(TimeSpan.FromMinutes(1));
        await ReplaceMembersAsync(app, passkey, home.DefaultTv, follower.UserId, readded.UserId);

        await app.ExecuteSqlAsync(Undo);

        (await MembersAsync(app)).Should().BeEquivalentTo(
            [(home.NeighbourTv, home.Neighbour), (home.DefaultTv, readded.UserId)], "a person created the second one, after the conversion");
        await using var db = app.Db();
        (await db.TvMemberOptOuts.AnyAsync(Ct)).Should().BeFalse();
        (await db.TvMemberConversions.AnyAsync(Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task AStartThatCannotConvert_Fails_AndTheNextOneGivesEverybodyWhatTheyHad()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var follower = await app.NewGuestAsync("Segue a padrao", TvOnly, 42);
        var before = await MembersAsync(app);
        await ForgetAsync(app);

        await using var broken = app.SecondInstance().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Modules:Tv:ConversionStartAttempts", "2");
            builder.UseSetting("Modules:Tv:ConversionRetrySeconds", "1");
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<IAgentDirectory>();
                services.AddScoped<IAgentDirectory, BrokenAgentDirectory>();
            });
        });
        var start = () => broken.Services;

        start.Should().Throw<InvalidOperationException>().WithMessage("*last conversion*");
        (await MembersAsync(app)).Should().BeEquivalentTo(before);
        await using var db = app.Db();
        (await db.TvImplicitAccessEnds.AnyAsync(Ct)).Should().BeFalse();
        var failures = app.Logs.Lines.Where(line => line.Contains("Não foi possível converter", StringComparison.Ordinal)).ToList();
        failures.Should().HaveCount(2).And.OnlyContain(line => line.Contains(nameof(InvalidOperationException), StringComparison.Ordinal)
            && !line.Contains(BrokenAgentDirectory.Detail, StringComparison.Ordinal));

        await using var next = app.SecondInstance();
        _ = next.Services;
        (await MembersAsync(app)).Should().BeEquivalentTo(
            [.. before, (home.DefaultTv, follower.UserId), (home.NeighbourTv, home.Administrator)]);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WithTheOptionOff_TheStartNeedsTheRecord(bool recorded)
    {
        await using var app = await TvApp.StartAsync(postgres);
        if (!recorded)
        {
            await ForgetAsync(app);
        }

        await using var next = app.SecondInstance().WithWebHostBuilder(builder => builder.UseSetting("Modules:Tv:ConvertImplicitAccess", "false"));
        var start = () => next.Services;

        if (recorded)
        {
            start.Should().NotThrow();
        }
        else
        {
            start.Should().Throw<InvalidOperationException>().WithMessage("*ConvertImplicitAccess*");
        }
    }

    [Fact]
    public async Task WhileTheRecordCannotBeRead_TheApiStarts_AndNoTvRouteAnswersWhoSeesWhat()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var away = new AwayDatabase(int.MaxValue);
        await using var next = StartingWith(app, away, attempts: 2);
        using var client = next.CreateDefaultClient(new Uri("https://localhost"));

        foreach (var route in new[] { "state", "tvs", "config", "config/agent", "permission", "siri/tokens" })
        {
            (await StatusAsync(app, client, route)).Should().Be(HttpStatusCode.ServiceUnavailable, route);
        }

        (await SiriAsync(client, SiriSecrets.Prefix + "curta")).Should().Be(HttpStatusCode.Unauthorized, "the format needs no database");
        (await SiriAsync(client, SiriSecrets.New().Token)).Should().Be(HttpStatusCode.ServiceUnavailable);
        away.Reads.Should().BeGreaterThanOrEqualTo(2, "the start tries again before it gives up on knowing");
        (await StatusAsync(app, client, "info")).Should().Be(HttpStatusCode.OK);
        await using (var scope = next.Services.CreateAsyncScope())
        {
            var run = () => scope.ServiceProvider.GetRequiredService<IPowerOffQueue>().RunOnceAsync(Ct);
            await run.Should().ThrowAsync<ImplicitAccessNotSettledException>("nothing may be reserved, or it would end as uncertain");
        }

        away.ComeBack();
        await TvApp.WaitUntilAsync(async () => await StatusAsync(app, client, "tvs") == HttpStatusCode.OK, "the record read again");
    }

    [Theory]
    [InlineData("ALTER TABLE tv.tv_implicit_access_end RENAME TO away", "ALTER TABLE tv.away RENAME TO tv_implicit_access_end")]
    [InlineData("ALTER SCHEMA tv RENAME TO away", "ALTER SCHEMA away RENAME TO tv")]
    public async Task WithoutTheTvTables_TheApiStartsAtOnce_AndTheTvAnswersWhenTheyAppear(string remove, string restore)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await app.ExecuteSqlAsync(remove);
        // One wait of the start alone would take 30 seconds.
        await using var next = StartingWith(app, new AwayDatabase(0), attempts: 2, retrySeconds: 30);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        using var client = next.CreateDefaultClient(new Uri("https://localhost"));

        clock.Elapsed.Should().BeLessThan(TimeSpan.FromSeconds(25), "the start does not wait");
        (await StatusAsync(app, client, "tvs")).Should().Be(HttpStatusCode.ServiceUnavailable);
        (await SiriAsync(client, SiriSecrets.New().Token)).Should().Be(HttpStatusCode.ServiceUnavailable);

        (await AttemptAsync(next.Services)).Should().Be(ImplicitAccessConversion.Outcome.NotInstalled);
        (await AttemptAsync(next.Services)).Should().Be(ImplicitAccessConversion.Outcome.NotInstalled);
        app.Logs.Lines.Where(line => line.Contains("As tabelas da TV não existem", StringComparison.Ordinal)
                && !line.StartsWith("Debug", StringComparison.Ordinal)).Should()
            .ContainSingle("only the first time is worth a warning").Which.Should().StartWith("Warning").And.Contain("42P01");
        app.Logs.Lines.Where(line => line.StartsWith("Error", StringComparison.Ordinal)
                && line.Contains("Failed executing", StringComparison.Ordinal)
                && line.Contains("tv_implicit_access_end", StringComparison.Ordinal)).Should()
            .ContainSingle("the repetitions do not read a table that is not there");

        await app.ExecuteSqlAsync(restore);
        (await AttemptAsync(next.Services)).Should().Be(ImplicitAccessConversion.Outcome.Finished);
        (await StatusAsync(app, client, "tvs")).Should().Be(HttpStatusCode.OK);
        (await SiriAsync(client, SiriSecrets.New().Token)).Should().Be(HttpStatusCode.Unauthorized, "the key is read and nobody has it");
    }

    [Fact]
    public async Task WhenTheTvTablesAppear_TheApiThatIsRunningOpensByItself()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await app.ExecuteSqlAsync("ALTER TABLE tv.tv_implicit_access_end RENAME TO away");
        await using var next = StartingWith(app, new AwayDatabase(0), attempts: 2);
        using var client = next.CreateDefaultClient(new Uri("https://localhost"));
        (await StatusAsync(app, client, "tvs")).Should().Be(HttpStatusCode.ServiceUnavailable);

        await app.ExecuteSqlAsync("ALTER TABLE tv.away RENAME TO tv_implicit_access_end");

        await TvApp.WaitUntilAsync(async () => await StatusAsync(app, client, "tvs") == HttpStatusCode.OK, "the record found");
    }

    [Fact]
    public async Task OneShortFailureAtTheStart_IsTriedAgain_AndTheApiStartsOpen()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var away = new AwayDatabase(1);
        await using var next = StartingWith(app, away, attempts: 3);

        next.Services.GetRequiredService<ImplicitAccessGate>().IsOpen.Should().BeTrue("the second attempt of the start read the record");
        away.Reads.Should().Be(2);
    }

    [Fact]
    public async Task WhenTheDatabaseRefusesTheReadingForGood_TheStartFails()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await app.ExecuteSqlAsync($"REVOKE SELECT ON tv.tv_implicit_access_end FROM {PostgresFixture.RuntimeRole}");
        await using var next = StartingWith(app, new AwayDatabase(0), attempts: 2);
        var start = () => next.Services;

        start.Should().Throw<InvalidOperationException>().WithMessage("*last conversion*");
        app.Logs.Lines.Where(line => line.Contains("Não foi possível converter", StringComparison.Ordinal)).Should()
            .HaveCount(2).And.OnlyContain(line => line.Contains(nameof(PostgresException), StringComparison.Ordinal));
    }

    private static async Task<HttpStatusCode> StatusAsync(TvApp app, HttpClient client, string route)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/v1/tv/" + route);
        request.Headers.Authorization = new("Bearer", app.Login.AccessToken);
        using var response = await client.SendAsync(request, Ct);
        return response.StatusCode;
    }

    private static async Task<HttpStatusCode> SiriAsync(HttpClient client, string key)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/shortcuts/tv") { Content = JsonContent.Create(new { action = "volume_up" }) };
        request.Headers.Add("X-Atalho-Token", key);
        using var response = await client.SendAsync(request, Ct);
        return response.StatusCode;
    }

    private static WebApplicationFactory<Program> StartingWith(TvApp app, AwayDatabase away, int attempts, int retrySeconds = 1) =>
        app.SecondInstance().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Modules:Tv:ConversionStartAttempts", attempts.ToString(System.Globalization.CultureInfo.InvariantCulture));
            builder.UseSetting("Modules:Tv:ConversionRetrySeconds", retrySeconds.ToString(System.Globalization.CultureInfo.InvariantCulture));
            builder.ConfigureTestServices(services => services.ConfigureDbContext<TvDbContext>(options => options.AddInterceptors(away)));
        });

    /// <summary>Fails the first readings of the record as a connection that dropped; with no limit, every reading of the module.</summary>
    private sealed class AwayDatabase(int failures) : DbCommandInterceptor
    {
        private int _reads;

        private volatile bool _back;

        public int Reads => Volatile.Read(ref _reads);

        public void ComeBack() => _back = true;

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            var isRecord = command.CommandText.Contains("tv_implicit_access_end", StringComparison.Ordinal);
            var fails = isRecord ? Interlocked.Increment(ref _reads) <= failures : failures == int.MaxValue;
            return fails && !_back ? throw new NpgsqlException("connection dropped") : ValueTask.FromResult(result);
        }
    }

    private sealed class BrokenAgentDirectory : IAgentDirectory
    {
        public const string Detail = "someone@uniover.test";

        public Task<AgentListing?> FindAsync(string slug, CancellationToken cancellationToken = default) => throw Broken();

        public Task<IReadOnlyList<AgentListing>> ListActiveAsync(CancellationToken cancellationToken = default) => throw Broken();

        public Task<IReadOnlyList<AgentListing>> ListActivePairedByAsync(Guid userId, CancellationToken cancellationToken = default) => throw Broken();

        public Task<IReadOnlyList<AgentListing>> ListActiveSharedWithAsync(Guid userId, CancellationToken cancellationToken = default) => throw Broken();

        public Task<AccountAgents> ListActiveOfAccountAsync(Guid userId, CancellationToken cancellationToken = default) => throw Broken();

        public Task<bool> WasPairedByAsync(Guid userId, string slug, CancellationToken cancellationToken = default) => throw Broken();

        public Task<IReadOnlyList<string>> ListSlugsPairedByAsync(Guid userId, CancellationToken cancellationToken = default) => throw Broken();

        private static InvalidOperationException Broken() => new(Detail);
    }
}
