using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The conversion of implicit access into memberships (ADR 0043, step b): nobody gains or loses a TV, nothing a person removed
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
    private sealed record Home(Guid Administrator, Guid DefaultTv, Guid Neighbour, Guid NeighbourTv);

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
        return new Home(administrator, defaultTv, neighbour.UserId, tv);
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

    private static Task ConvertAsync(IServiceProvider services) =>
        services.GetServices<IHostedService>().OfType<ImplicitAccessConversion>().Single().RunAsync(Ct);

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
        var before = await AccessAsync(app);
        var membersBefore = await MembersAsync(app);
        await using var db = app.Db();
        var history = await db.CommandAudit.CountAsync(Ct);
        var messages = await db.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM tv.outbox_messages").SingleAsync(Ct);

        await ConvertAsync(app.Services);

        (await AccessAsync(app)).Should().BeEquivalentTo(before);
        before[follower.UserId].Should().Equal(home.DefaultTv);
        before[home.Administrator].Should().BeEquivalentTo([home.DefaultTv, home.NeighbourTv]);
        before[noModule.UserId].Should().BeEmpty();
        (await MembersAsync(app)).Except(membersBefore).Should().BeEquivalentTo(
            [(home.DefaultTv, follower.UserId), (home.DefaultTv, paused.UserId), (home.NeighbourTv, home.Administrator)],
            "a removed, a disabled and a module-less account get nothing, and the administrator already owns the default TV");
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(history);
        (await db.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM tv.outbox_messages").SingleAsync(Ct)).Should().Be(messages);
    }

    [Fact]
    public async Task SecondRun_CreatesNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await HomeAsync(app);
        await app.NewGuestAsync("Segue a padrao", TvOnly, 42);
        await ConvertAsync(app.Services);
        var once = await MembersAsync(app);
        await using var db = app.Db();
        var recorded = await db.TvMemberConversions.CountAsync(Ct);
        app.Time.Advance(TimeSpan.FromMinutes(5));

        await ConvertAsync(app.Services);

        (await MembersAsync(app)).Should().BeEquivalentTo(once);
        (await db.TvMemberConversions.CountAsync(Ct)).Should().Be(recorded).And.Be(2);
    }

    [Fact]
    public async Task EachStart_ConvertsWhoCameInThroughTheImplicitRule()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { ConvertAtStart = true });
        var home = await HomeAsync(app);
        var follower = await app.NewGuestAsync("Segue a padrao", TvOnly, 42);

        await using var next = app.SecondInstance();
        _ = next.Services;

        await TvApp.WaitUntilAsync(
            async () => (await MembersAsync(app)).IsSupersetOf([(home.DefaultTv, follower.UserId), (home.NeighbourTv, home.Administrator)]),
            "memberships created at the start");
    }

    [Fact]
    public async Task AccountWithTheMarkOfRemoval_StaysOut_TheAdministratorIncluded()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var guest = await app.NewGuestAsync("Retirada", TvOnly, 42);
        using var passkey = await PasskeyAsync(app);
        await ConvertAsync(app.Services);
        await ReplaceMembersAsync(app, passkey, home.DefaultTv);
        await ReplaceMembersAsync(app, passkey, home.NeighbourTv, home.Neighbour);
        await using var db = app.Db();
        (await db.TvMemberOptOuts.Select(o => o.UserId).ToListAsync(Ct)).Should().BeEquivalentTo([guest.UserId, home.Administrator]);

        await ConvertAsync(app.Services);

        (await MembersAsync(app)).Should().BeEquivalentTo([(home.NeighbourTv, home.Neighbour)]);
    }

    [Fact]
    public async Task AdministratorRemovedFromOneOfSeveralTvs_IsNotBroughtBack_EvenWhenAddedByHand()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        var other = await AddTvAsync(app, home.Neighbour, "PC do Quarto");
        using var passkey = await PasskeyAsync(app);
        // Added by hand before any run: no record of a conversion tells this removal from "never had one".
        await ReplaceMembersAsync(app, passkey, home.NeighbourTv, home.Neighbour, home.Administrator);
        await ReplaceMembersAsync(app, passkey, other, home.Neighbour, home.Administrator);
        await ReplaceMembersAsync(app, passkey, other, home.Neighbour);
        await using var db = app.Db();
        (await db.TvMemberOptOuts.AnyAsync(Ct)).Should().BeFalse("the account still has another TV, so there is no mark");

        await ConvertAsync(app.Services);

        (await MembersAsync(app)).Should().Contain((home.NeighbourTv, home.Administrator)).And.NotContain((other, home.Administrator));
    }

    [Fact]
    public async Task TwoRunsAtTheSameTime_LeaveOneMembership()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var home = await HomeAsync(app);
        await using var second = app.SecondInstance();
        var follower = await app.NewGuestAsync("Segue a padrao", TvOnly, 42);

        // Both are held at the lock and let go together: neither can finish before the other starts.
        await using (var gate = app.Db())
        {
            await using var hold = await gate.Database.BeginTransactionAsync(Ct);
            await TvMembershipLedger.LockAsync(gate, Ct);
            var runs = Task.WhenAll(ConvertAsync(app.Services), ConvertAsync(second.Services));
            await TvApp.WaitUntilAsync(
                async () => await gate.Database.SqlQuery<int>(
                    $"SELECT count(*)::int AS \"Value\" FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())")
                    .SingleAsync(Ct) == 2,
                "both runs waiting");
            await hold.CommitAsync(Ct);
            await runs;
        }

        await using var db = app.Db();
        (await db.TvMemberConversions.Select(c => new { c.TvId, c.UserId }).ToListAsync(Ct)).Should().BeEquivalentTo(
            [new { TvId = home.DefaultTv, follower.UserId }, new { TvId = home.NeighbourTv, UserId = home.Administrator }]);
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
        var before = await AccessAsync(app);
        await ConvertAsync(app.Services);
        await ReplaceMembersAsync(app, passkey, home.DefaultTv, follower.UserId);
        app.Time.Advance(TimeSpan.FromMinutes(1));
        await ReplaceMembersAsync(app, passkey, home.DefaultTv, follower.UserId, readded.UserId);

        await app.ExecuteSqlAsync(Undo);

        (await MembersAsync(app)).Should().BeEquivalentTo(
            [(home.NeighbourTv, home.Neighbour), (home.DefaultTv, readded.UserId)], "a person created the second one, after the conversion");
        await using var db = app.Db();
        (await db.TvMemberOptOuts.AnyAsync(Ct)).Should().BeFalse();
        (await db.TvMemberConversions.AnyAsync(Ct)).Should().BeFalse();
        (await AccessAsync(app)).Should().BeEquivalentTo(before);
    }

    [Fact]
    public async Task FailureOfAPort_LeavesTheApiRunning_AndNothingHalfDone()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services =>
            {
                services.RemoveAll<IAgentDirectory>();
                services.AddScoped<IAgentDirectory, BrokenAgentDirectory>();
            },
        });
        await HomeAsync(app);
        await app.NewGuestAsync("Segue a padrao", TvOnly, 42);
        var before = await MembersAsync(app);

        await ConvertAsync(app.Services);

        (await MembersAsync(app)).Should().BeEquivalentTo(before);
        app.Logs.Lines.Should().ContainSingle(line => line.Contains("Não foi possível converter", StringComparison.Ordinal))
            .Which.Should().Contain(nameof(InvalidOperationException)).And.NotContain(BrokenAgentDirectory.Detail);
        using var alive = await app.GetAsync("/api/v1/tv/tvs");
        alive.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private sealed class BrokenAgentDirectory : IAgentDirectory
    {
        public const string Detail = "someone@uniover.test";

        public Task<AgentListing?> FindAsync(string slug, CancellationToken cancellationToken = default) => throw Broken();

        public Task<IReadOnlyList<AgentListing>> ListActiveAsync(CancellationToken cancellationToken = default) => throw Broken();

        public Task<IReadOnlyList<AgentListing>> ListActivePairedByAsync(Guid userId, CancellationToken cancellationToken = default) => throw Broken();

        public Task<bool> WasPairedByAsync(Guid userId, string slug, CancellationToken cancellationToken = default) => throw Broken();

        public Task<IReadOnlyList<string>> ListSlugsPairedByAsync(Guid userId, CancellationToken cancellationToken = default) => throw Broken();

        private static InvalidOperationException Broken() => new(Detail);
    }
}
