using System.Data.Common;
using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

/// <summary>The database sleeps while nothing happens, and what happens is still looked at without waiting for the timer (ADR 0062).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessSleepTests(PostgresFixture postgres)
{
    private const string DropType = "tv.access.drop.v2";
    private const string Table = "tv_phone_access";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task APermissionOnAConnectedPc_CausesNoQuery_BetweenTwoChecks()
    {
        var counter = new CommandCounter();
        await using var app = await TvApp.StartAsync(postgres, new() { ConfigureServices = counter.Watch });
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await using var agent = await scene.ConnectAsync();
        await scene.NothingElseReachedAsync(agent);
        await TvPhoneAccessScene.PassAsync(app, TimeSpan.FromMinutes(5));

        counter.Enabled = true;
        await TvPhoneAccessScene.PassAsync(app, TimeSpan.FromMinutes(350));
        counter.CountOf(Table).Should().Be(0);

        await TvPhoneAccessScene.PassAsync(app, TimeSpan.FromMinutes(10));
        await TvApp.WaitUntilAsync(() => counter.CountOf(Table) > 0, "the safety net");
        await Task.Delay(300, Ct);
        var oneCheck = counter.CountOf(Table);
        await TvPhoneAccessScene.PassAsync(app, TimeSpan.FromMinutes(340));
        counter.CountOf(Table).Should().Be(oneCheck);
    }

    [Fact]
    public async Task ADropThatThePcDoesNotTake_IsSentFiveTimesInTwoHours()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true, dropping: true);
        await using var agent = await scene.ConnectAsync();
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, DropType), TvApp.Failed("failed"));
        var sent = 1;

        var next = TvApp.NextCommandAsync(agent);
        for (var minute = 0; minute < 120; minute++)
        {
            app.Time.Advance(TimeSpan.FromMinutes(1));
            await Task.WhenAny(next, Task.Delay(50, Ct));
            if (next.IsCompleted)
            {
                var drop = await next;
                drop.GetProperty("type").GetString().Should().Be(DropType);
                sent++;
                await TvApp.ReplyAsync(agent, drop, TvApp.Failed("failed"));
                await Task.Delay(100, Ct);
                next = TvApp.NextCommandAsync(agent);
            }
        }

        await TvPhoneAccessScene.PassAsync(app, TimeSpan.FromHours(6), next);
        (await TvSharedPc.Within(next)).GetProperty("type").GetString().Should().Be(DropType, "the safety net is still there");
        sent.Should().Be(5, "at once and after 1, 5, 15 and 60 minutes");
        (await scene.RowsAsync()).Should().ContainSingle().Which.DropAt.Should().NotBeNull();
    }

    [Fact]
    public async Task ADropAskedByThePerson_ThatThePcDoesNotTake_GoesAgainAfterAMinute()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        await scene.AddRowAsync(mayHold: true);
        var request = scene.DropAsync();
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, DropType), TvApp.Failed("failed"));
        await TvPhoneAccessScene.StatusAsync(request, "pending");

        app.Time.Advance(TimeSpan.FromMinutes(1));

        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, DropType));
        await TvApp.WaitUntilAsync(async () => (await scene.RowsAsync()).Count == 0, "the confirmation");
    }

    [Fact]
    public async Task ADatabaseThatCannotBeRead_IsReadAgainAfterAMinute()
    {
        var failing = new FailingTable();
        await using var app = await TvApp.StartAsync(
            postgres, new() { ConfigureServices = s => s.ConfigureDbContext<TvDbContext>(b => b.AddInterceptors(failing)) });
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: true, dropping: true);
        failing.Enabled = true;
        await using var agent = await scene.ConnectAsync();
        await TvApp.WaitUntilAsync(() => failing.Failures == 1, "the read after the hello");
        await Task.Delay(200, Ct);
        failing.Enabled = false;

        app.Time.Advance(TimeSpan.FromMinutes(1));

        await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
    }

    [Theory]
    [InlineData(UserAccessChangeKind.AccountDisabled, null)]
    [InlineData(UserAccessChangeKind.ThingsChanged, null)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, "module:pc")]
    public async Task AChangedAccess_IsLookedAtAtOnce(UserAccessChangeKind kind, string? module)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (theirs, agent, _) = await SharedAsync(app);
        await using (agent)
        {
            await TvSharedPc.EndShareAsync(app, theirs.Pc, theirs.Owner.UserId);
            await using (var scope = app.Services.CreateAsyncScope())
            {
                foreach (var listener in scope.ServiceProvider.GetServices<IUserAccessListener>().Where(l => l.GetType().Assembly == typeof(TvDbContext).Assembly))
                {
                    await listener.ChangedAsync(new UserAccessChange(theirs.Owner.UserId, kind, Module: module), Ct);
                }
            }

            await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        }
    }

    [Theory]
    [InlineData("list")]
    [InlineData("state")]
    [InlineData("permission")]
    public async Task ARequestAboutTheTv_LooksAtItsPc_AtMostEveryFiveMinutes_WithoutWaiting(string request)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (theirs, agent, _) = await SharedAsync(app);
        await using (agent)
        {
            await TvSharedPc.EndShareAsync(app, theirs.Pc, theirs.Owner.UserId);
            await AskAsync(app, theirs, request);
            await Task.Delay(300, Ct);
            (await theirs.RowsAsync()).Should().ContainSingle().Which.DropAt.Should().BeNull("the hello looked less than 5 minutes ago");

            app.Time.Advance(TimeSpan.FromMinutes(5));
            await AskAsync(app, theirs, request);

            // The answer came and the PC has not confirmed anything yet.
            await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        }
    }

    [Fact]
    public async Task ARequestAboutAnotherTvOfThePc_LooksToo()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (theirs, agent, pcOwner) = await SharedAsync(app);
        await using (agent)
        {
            await using (var db = app.Db())
            {
                db.Tvs.Add(ConfiguredTv.Create("Quarto", theirs.Pc.Slug, isDefault: false, Guid.NewGuid(), app.Time.GetUtcNow()));
                await db.SaveChangesAsync(Ct);
            }

            await TvSharedPc.EndShareAsync(app, theirs.Pc, theirs.Owner.UserId);
            app.Time.Advance(TimeSpan.FromMinutes(5));

            using var answer = await app.GetAsync(TvRouteOwnership.TvsUrl, pcOwner.Login.AccessToken);

            answer.StatusCode.Should().Be(HttpStatusCode.OK);
            await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        }
    }

    /// <summary>Somebody gave the permission of a TV without a PC to the PC that is shared with them, which is connected and was looked at.</summary>
    private static async Task<(TvPhoneAccessScene Theirs, FakeAgent Agent, GuestSession PcOwner)> SharedAsync(TvApp app)
    {
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var member = await TvSharedPc.PersonAsync(app, "Primo", 141);
        await TvSharedPc.ShareAsync(app, scene.Pc, member.UserId);
        var theirs = scene with { Owner = member, Tv = await TvPhoneAccessScene.PhoneTvAsync(app, member, "samsung", 'c') };
        await theirs.AddRowAsync(mayHold: true);
        var agent = await scene.ConnectAsync();
        await scene.NothingElseReachedAsync(agent);
        return (theirs, agent, scene.Owner);
    }

    private static async Task AskAsync(TvApp app, TvPhoneAccessScene theirs, string request)
    {
        var url = request switch
        {
            "list" => TvRouteOwnership.TvsUrl,
            "permission" => "/api/v1/tv/permission",
            _ => $"/api/v1/tv/state?tvId={theirs.Tv}",
        };
        using var answer = await app.GetAsync(url, theirs.Owner.Login.AccessToken);
        answer.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private sealed class FailingTable : DbCommandInterceptor
    {
        private int _failures;

        public volatile bool Enabled;

        public int Failures => _failures;

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Enabled && command.CommandText.Contains(Table, StringComparison.Ordinal))
            {
                Interlocked.Increment(ref _failures);
                throw new InvalidOperationException("The database is away.");
            }

            return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
