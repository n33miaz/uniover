using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using static UniOver.IntegrationTests.Tv.TvJoinedTests;
using static UniOver.IntegrationTests.Tv.TvJoinOldAppTests;

namespace UniOver.IntegrationTests.Tv;

/// <summary>A Siri key made for the record of a phone follows the TV after the join (ADR 0061).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvJoinSiriTests(PostgresFixture postgres)
{
    private const string Package = "com.exemplo.video";

    private static readonly string[] Permissions = ["module:tv", "tv:control", "tv:launch"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Setup(GuestSession Owner, Guid From, Guid Into, PairedAgent Pc);

    [Theory]
    [InlineData("old")]
    [InlineData("new")]
    [InlineData(null)]
    public async Task AKeyOfTheRecordOfThePhone_CommandsTheTvThatStayed(string? named)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var key = await AddKeyAsync(app, setup.Owner, setup.From, "volume_up");
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);
        await using var agent = await ConnectAsync(app, setup.Pc);

        await ShouldPressVolumeUpAsync(app, agent, key, named switch { "old" => setup.From, "new" => setup.Into, _ => null });

        await using var db = app.Db();
        var row = await db.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.Key, Ct);
        (row.UserId, row.TvId, row.Ok).Should().Be((setup.Owner.UserId, setup.Into, true));
        (await db.SiriTokens.AsNoTracking().SingleAsync(Ct)).LastUsedAt.Should().NotBeNull();
    }

    [Fact]
    public async Task AnotherTv_OrAnActionOutOfTheScope_IsStillRefused()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var key = await AddKeyAsync(app, setup.Owner, setup.From, "volume_up");
        var another = await TvRouteOwnership.TvOfAsync(app, setup.Owner.UserId, "TV do Quarto");
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);

        foreach (var body in new object[]
        {
            new { tv = another, action = "volume_up" }, new { tv = Guid.NewGuid(), action = "volume_up" }, new { tv = setup.From, action = "mute" },
        })
        {
            using var response = await TriggerAsync(app, key, body);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        await using var db = app.Db();
        (await db.CommandAudit.AsNoTracking().Where(a => a.Command == TvCommandNames.SiriDenied).Select(a => a.ErrorCode).ToListAsync(Ct))
            .Should().BeEquivalentTo("other_tv", "other_tv", "out_of_scope");
    }

    [Fact]
    public async Task APersonTakenOutOfTheJoinedTv_NoLongerCommandsItWithTheKey()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var member = await SharedWithAsync(app, setup.From);
        var key = await AddKeyAsync(app, member, setup.From, "volume_up");
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);
        await using (var agent = await ConnectAsync(app, setup.Pc))
        {
            await ShouldPressVolumeUpAsync(app, agent, key, null);
        }

        using (var removed = await app.SendAsync(
            HttpMethod.Put, $"{TvsUrl}/{setup.Into}/members", new { userIds = Array.Empty<Guid>() }, setup.Owner.Login.AccessToken))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var response = await TriggerAsync(app, key, new { action = "volume_up" });
        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task ErasingTheRecordOfThePhone_MovesItsKeysAsTheyWere_AndTheyStillWork()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var key = await AddKeyAsync(app, setup.Owner, setup.From, "volume_up", "key:HOME");
        await AddKeyAsync(app, setup.Owner, setup.Into, "mute");
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);
        var before = await KeysAsync(app);

        await EraseRecordOfThePhoneAsync(app, setup);

        var after = await KeysAsync(app);
        after.Should().HaveCount(2).And.OnlyContain(k => k.TvId == setup.Into);
        after.Should().BeEquivalentTo(before, options => options.Excluding(k => k.TvId).WithStrictOrdering());
        await using var agent = await ConnectAsync(app, setup.Pc);
        await ShouldPressVolumeUpAsync(app, agent, key, setup.From);
        await ShouldPressVolumeUpAsync(app, agent, key, setup.Into);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DeletingTheJoinedTv_DeletesTheKeysOfBothRecords(bool afterTheDailyJob)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        await AddKeyAsync(app, setup.Owner, setup.From, "volume_up");
        await AddKeyAsync(app, setup.Owner, setup.Into, "volume_up");
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);
        if (afterTheDailyJob)
        {
            await EraseRecordOfThePhoneAsync(app, setup);
        }

        using var delete = await app.SendAsync(HttpMethod.Delete, $"{TvsUrl}/{setup.Into}", bearer: setup.Owner.Login.AccessToken);

        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await KeysAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task AnAppOfTheKey_OpensOnTheTvThatStayed_AndAnswersAsAMissingAppWithoutIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var (key, appId) = await AddKeyOfAnAppAsync(app, setup);
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);
        await using var agent = await ConnectAsync(app, setup.Pc);
        var body = new { action = "app", app = appId };

        var opened = await ShouldReachThePcAsync(app, agent, key, body);
        opened.GetProperty("target").GetProperty("value").GetString().Should().Be(Package);

        await using (var db = app.Db())
        {
            await db.Shortcuts.Where(s => s.TvId == setup.Into).ExecuteUpdateAsync(set => set.SetProperty(s => s.Installed, false), Ct);
        }

        using (var uninstalled = await TriggerAsync(app, key, body))
        {
            uninstalled.StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        await using (var db = app.Db())
        {
            await db.Shortcuts.Where(s => s.TvId == setup.Into).ExecuteDeleteAsync(Ct);
        }

        using var missing = await TriggerAsync(app, key, body);
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    /// <summary>The iPhone goes on sending the id of the app of the record that was erased.</summary>
    [Fact]
    public async Task AnAppOfTheKey_StillOpensAfterTheRecordOfThePhoneIsErased()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var (key, appId) = await AddKeyOfAnAppAsync(app, setup);
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);
        var body = new { action = "app", app = appId };
        await using (var agent = await ConnectAsync(app, setup.Pc))
        {
            await ShouldReachThePcAsync(app, agent, key, body);
        }

        await EraseRecordOfThePhoneAsync(app, setup);

        Guid same;
        await using (var db = app.Db())
        {
            same = (await db.Shortcuts.AsNoTracking().SingleAsync(s => s.TvId == setup.Into && s.Package == Package, Ct)).Id;
        }

        await using var pc = await ConnectAsync(app, setup.Pc);
        foreach (var order in new object[] { body, new { action = "app", app = same } })
        {
            var opened = await ShouldReachThePcAsync(app, pc, key, order);
            opened.GetProperty("target").GetProperty("value").GetString().Should().Be(Package);
        }

        using (var other = await TriggerAsync(app, key, new { action = "app", app = Guid.NewGuid() }))
        {
            other.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        // Only the account that owns the house lists keys, so the key goes to it, on a TV it sees.
        await using (var identity = app.Identity())
        {
            var admin = (await identity.Users.SingleAsync(u => u.Email == app.OwnerEmail, Ct)).Id;
            await using var db = app.Db();
            var seen = (await db.Tvs.SingleAsync(t => t.IsDefault, Ct)).Id;
            await db.SiriTokens.ExecuteUpdateAsync(set => set.SetProperty(t => t.UserId, admin).SetProperty(t => t.TvId, seen), Ct);
        }

        using var list = await app.GetAsync("/api/v1/tv/siri/tokens");
        list.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(list)).GetProperty("items")[0].GetProperty("actions").EnumerateArray().Select(a => a.GetString())
            .Should().Equal($"app:{same}");
    }

    [Fact]
    public async Task AnAppTheTvThatStayedNoLongerHas_AnswersAsAMissingAppAfterTheErasure()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var (key, appId) = await AddKeyOfAnAppAsync(app, setup);
        await JoinAsync(app, setup.Owner, setup.From, setup.Into);
        await using (var db = app.Db())
        {
            await db.Shortcuts.Where(s => s.TvId == setup.Into).ExecuteDeleteAsync(Ct);
        }

        await EraseRecordOfThePhoneAsync(app, setup);

        using var response = await TriggerAsync(app, key, new { action = "app", app = appId });

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await KeysAsync(app)).Should().ContainSingle().Which.Actions.Should().Equal($"app:{appId}");
    }

    private static async Task<(string Key, Guid AppId)> AddKeyOfAnAppAsync(TvApp app, Setup setup)
    {
        var shortcut = Shortcut.Create(setup.From, Package, "Vídeo", 1, app.Time.GetUtcNow());
        await using (var db = app.Db())
        {
            db.Shortcuts.Add(shortcut);
            await db.SaveChangesAsync(Ct);
        }

        return (await AddKeyAsync(app, setup.Owner, setup.From, $"app:{shortcut.Id}"), shortcut.Id);
    }

    private static async Task<Setup> SetUpAsync(TvApp app)
    {
        var owner = await app.NewGuestAsync("Sogro", Permissions, 230);
        using var response = await app.PostAsync(
            TvsUrl + Follows, new { name = "Sala", family = "android", deviceHash = new string('a', 64) }, owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var from = (await TvApp.JsonAsync(response)).GetProperty("id").GetGuid();
        var pc = await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC da Sala");
        var into = ConfiguredTv.Create("TV do PC", pc.Slug, isDefault: false, owner.UserId, app.Time.GetUtcNow());
        await using (var db = app.Db())
        {
            db.Tvs.Add(into);
            await db.SaveChangesAsync(Ct);
        }

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        return new Setup(owner, from, into.Id, pc);
    }

    private static async Task<string> AddKeyAsync(TvApp app, GuestSession person, Guid tv, params string[] actions)
    {
        var (secret, hash) = SiriSecrets.New();
        var now = app.Time.GetUtcNow();
        await using var db = app.Db();
        db.SiriTokens.Add(SiriToken.Create(person.UserId, tv, "iPhone", hash, actions, now, now.AddDays(90)));
        await db.SaveChangesAsync(Ct);
        // Used before, but long enough ago for the next use to be written.
        await db.SiriTokens.Where(t => t.TokenHash == hash).ExecuteUpdateAsync(set => set.SetProperty(t => t.LastUsedAt, now.AddHours(-1)), Ct);
        return secret;
    }

    private static async Task<List<SiriToken>> KeysAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.SiriTokens.AsNoTracking().OrderBy(t => t.Id).ToListAsync(Ct);
    }

    private static async Task<FakeAgent> ConnectAsync(TvApp app, PairedAgent pc)
    {
        var agent = await app.ConnectAsync(pc);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(pc.Slug)?.Connected == true, "agent connected");
        return agent;
    }

    private static async Task EraseRecordOfThePhoneAsync(TvApp app, Setup setup)
    {
        await AnswerAsync(app, setup.Owner, setup.Into, ok: true);
        await PassAsync(app, "15 days");
        await PurgeAsync(app);
        (await TvRouteOwnership.ReadAsync(app, setup.From)).Should().BeNull();
    }

    private static async Task ShouldPressVolumeUpAsync(TvApp app, FakeAgent agent, string key, Guid? tv)
    {
        var body = await ShouldReachThePcAsync(app, agent, key, new { tv, action = "volume_up" });
        body.GetRawText().Should().Be("{\"key\":\"VOLUME_UP\"}");
    }

    /// <summary>The body of the command the PC received, after the key was answered with success.</summary>
    private static async Task<JsonElement> ShouldReachThePcAsync(TvApp app, FakeAgent agent, string key, object order)
    {
        var request = TriggerAsync(app, key, order);
        // A refusal is answered at once, and its status says more than a command that never comes.
        if (await Task.WhenAny(request, Task.Delay(TimeSpan.FromMilliseconds(250), Ct)) == request)
        {
            (await request).StatusCode.Should().Be(HttpStatusCode.OK, "the order has to reach the PC");
        }

        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command);
        using var response = await request.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return command.GetProperty("body");
    }

    private static Task<HttpResponseMessage> TriggerAsync(TvApp app, string key, object body)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/shortcuts/tv") { Content = JsonContent.Create(body) };
        request.Headers.Add("X-Atalho-Token", key);
        request.Headers.Add("X-Forwarded-For", TvApp.ClientIp);
        return app.Client.SendAsync(request, Ct);
    }
}
