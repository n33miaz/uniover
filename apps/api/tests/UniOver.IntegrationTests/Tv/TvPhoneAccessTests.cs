using System.Data.Common;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

/// <summary>A phone with the permission of a Samsung TV and a PC that drives that TV, both of one person. Every value is made up.</summary>
internal sealed record TvPhoneAccessScene(TvApp App, GuestSession Owner, Guid Tv, PairedAgent Pc)
{
    public const string PublicKeyMark = "PublicKeyOfTheTestxxxx";
    public const string SealedMark = "SealedTextOfTheTestxxxxx";

    public static readonly string[] Capable = ["tv.remote", "tv.kind.samsung", .. TvSharedPc.Free, "tv.access.v2"];

    /// <summary>It erases by the TV, whoever gave the permission: the API gives it nothing.</summary>
    public static readonly string[] OfTheFormerAgent = [.. Capable.Select(c => c == "tv.access.v2" ? "tv.access.v1" : c)];

    public static readonly string PublicKey = "BA" + string.Concat(Enumerable.Repeat(PublicKeyMark, 4))[..84] + "A=";
    public static readonly string Sealed = string.Concat(Enumerable.Repeat(SealedMark, 6));

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public string BeginUrl => $"{TvRouteOwnership.TvsUrl}/{Tv}/phone-access";

    public string PutUrl => BeginUrl + "/put";

    public static async Task<TvPhoneAccessScene> SetAsync(TvApp app)
    {
        var owner = await TvSharedPc.PersonAsync(app, "Sogro", 140);
        var tv = await PhoneTvAsync(app, owner, "samsung", 'a');
        return new(app, owner, tv, await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC do Sogro"));
    }

    public static async Task<Guid> PhoneTvAsync(TvApp app, GuestSession owner, string family, char hash)
    {
        using var response = await app.PostAsync(
            TvRouteOwnership.TvsUrl, new { name = "Sala " + hash, family, deviceHash = new string(hash, 64) }, owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).GetProperty("id").GetGuid();
    }

    public Task<FakeAgent> ConnectAsync() => TvSharedPc.ConnectAsync(App, Pc, Capable);

    /// <summary>For a test that stores a pending drop next: the look of the hello can no longer send it.</summary>
    public async Task<FakeAgent> ConnectAndBeLookedAtAsync(LookAfterHello look)
    {
        var agent = await ConnectAsync();
        await look.Ended.WaitAsync(FakeAgent.Patience, Ct);
        return agent;
    }

    public Task<HttpResponseMessage> BeginAsync(string? slug = null, string? bearer = null) =>
        App.PostAsync(BeginUrl, new { agentSlug = slug ?? Pc.Slug }, bearer ?? Owner.Login.AccessToken);

    public Task<HttpResponseMessage> PutAsync(Guid transferId, string? text = null, string? bearer = null) =>
        App.PostAsync(PutUrl, new { transferId, @sealed = text ?? Sealed }, bearer ?? Owner.Login.AccessToken);

    public Task<HttpResponseMessage> DropAsync(string? slug = null, string? bearer = null) =>
        App.SendAsync(HttpMethod.Delete, $"{BeginUrl}/{slug ?? Pc.Slug}", bearer: bearer ?? Owner.Login.AccessToken);

    /// <summary>The PC lists the TV it drives and the <c>begin</c> that follows is returned unanswered.</summary>
    public static async Task<JsonElement> ReceiveBeginAsync(FakeAgent agent)
    {
        await TvSharedPc.AnswerSearchAsync(agent, controlled: true, kind: "samsung");
        return await ReceiveAsync(agent, "tv.access.begin.v1");
    }

    public static async Task<JsonElement> ReceiveAsync(FakeAgent agent, string type)
    {
        var command = await TvSharedPc.Within(TvApp.NextCommandAsync(agent));
        command.GetProperty("type").GetString().Should().Be(type);
        return command;
    }

    /// <summary>The time goes by, one hour at a time, with a moment for what each hour starts.</summary>
    public static async Task PassAsync(TvApp app, TimeSpan time, Task? until = null)
    {
        for (var left = time; left > TimeSpan.Zero && until?.IsCompleted != true; left -= TimeSpan.FromHours(1))
        {
            app.Time.Advance(left < TimeSpan.FromHours(1) ? left : TimeSpan.FromHours(1));
            await Task.WhenAny(until ?? Task.Delay(Timeout.Infinite, Ct), Task.Delay(200, Ct));
        }
    }

    /// <summary>Nothing tells that there is a command for the PC: only the timer finds it.</summary>
    public static async Task<JsonElement> ReceiveAtTheTimerAsync(TvApp app, FakeAgent agent, string type)
    {
        var next = TvApp.NextCommandAsync(agent);
        await PassAsync(app, TimeSpan.FromHours(7), next);
        var command = await TvSharedPc.Within(next);
        command.GetProperty("type").GetString().Should().Be(type);
        return command;
    }

    public static Task OfferAsync(FakeAgent agent, JsonElement begin, Guid? transferId = null) =>
        agent.SendTextAsync(agent.Envelope(
            "tv.access.offer.v1",
            new JsonObject
            {
                ["transferId"] = transferId ?? begin.GetProperty("body").GetProperty("transferId").GetGuid(),
                ["publicKey"] = PublicKey,
            },
            begin.GetProperty("id").GetGuid()));

    /// <summary>A delivery that the PC opened, with its code on the screen.</summary>
    public async Task<Guid> OpenAsync(FakeAgent agent)
    {
        var request = BeginAsync();
        var begin = await ReceiveBeginAsync(agent);
        await OfferAsync(agent, begin);
        await TvApp.ReplyAsync(agent, begin);
        var body = await StatusAsync(request, "ok");
        return body.GetProperty("transferId").GetGuid();
    }

    public static void ShouldName(JsonElement drop, TvPhoneAccess delivery)
    {
        var body = drop.GetProperty("body");
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("transferId", "tvId");
        body.GetProperty("transferId").GetGuid().Should().Be(delivery.DeliveryId);
        body.GetProperty("tvId").GetString().Should().Be(delivery.NearbyId);
    }

    public static async Task<JsonElement> StatusAsync(Task<HttpResponseMessage> request, string expected)
    {
        using var response = await TvSharedPc.Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("status").GetString().Should().Be(expected);
        return body;
    }

    public static async Task ShouldBeNotFoundAsync(Task<HttpResponseMessage> request)
    {
        using var response = await TvSharedPc.Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    /// <summary>The next command the PC sees is a search made now: nothing was sent to it before.</summary>
    public async Task NothingElseReachedAsync(FakeAgent agent)
    {
        var probe = TvSharedPc.SearchAsync(App, Pc.Slug, Owner.Login.AccessToken);
        await TvSharedPc.AnswerSearchAsync(agent);
        (await probe).Dispose();
    }

    public async Task<List<TvPhoneAccess>> RowsAsync()
    {
        await using var db = App.Db();
        return await db.TvPhoneAccess.AsNoTracking().OrderBy(a => a.BegunAt).ToListAsync(Ct);
    }

    /// <summary>What a former delivery of this TV left, or of a TV of somebody else with <paramref name="ofSomebodyElse"/>.</summary>
    public async Task<TvPhoneAccess> AddRowAsync(
        bool mayHold, bool dropping = false, string nearbyId = TvSharedPc.FoundTv, bool ofSomebodyElse = false)
    {
        var now = App.Time.GetUtcNow();
        var row = TvPhoneAccess.Begin(
            ofSomebodyElse ? Guid.NewGuid() : Tv, ofSomebodyElse ? Guid.NewGuid() : Owner.UserId, Pc.Slug, nearbyId, Guid.NewGuid(), now);
        await using var db = App.Db();
        db.TvPhoneAccess.Add(row);
        await db.SaveChangesAsync(Ct);
        await db.TvPhoneAccess.Where(a => a.Id == row.Id).ExecuteUpdateAsync(
            set => set.SetProperty(a => a.MayHold, mayHold).SetProperty(a => a.TransferId, (Guid?)null)
                .SetProperty(a => a.DropAt, dropping ? now : null),
            Ct);
        return row;
    }
}

/// <summary>
/// A hello starts a look at the permissions that nobody waits for. Its last query reads the pending drops of the PC: once that is
/// answered, a drop stored later is not one the look sends.
/// </summary>
internal sealed class LookAfterHello : DbCommandInterceptor
{
    private readonly TaskCompletionSource _ended = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public Task Ended => _ended.Task;

    public void Watch(IServiceCollection services) => services.ConfigureDbContext<TvDbContext>(b => b.AddInterceptors(this));

    public override ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
    {
        if (command.CommandText.Contains("drop_at IS NOT NULL", StringComparison.Ordinal))
        {
            _ended.TrySetResult();
        }

        return ValueTask.FromResult(result);
    }
}

/// <summary>The first half of giving the permission of the phone to a PC (ADR 0062): who may, and what the app gets to compute the code.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessTests(PostgresFixture postgres)
{
    [Fact]
    public async Task Begin_ReturnsTheOfferOfThePc_AndNoCode()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();

        var request = scene.BeginAsync();
        var begin = await TvPhoneAccessScene.ReceiveBeginAsync(agent);
        var sent = begin.GetProperty("body");
        sent.GetProperty("tvId").GetString().Should().Be(TvSharedPc.FoundTv);
        sent.GetProperty("name").GetString().Should().Be("Sala a");
        // An offer of another delivery is nobody's.
        await TvPhoneAccessScene.OfferAsync(agent, begin, Guid.NewGuid());
        await TvPhoneAccessScene.OfferAsync(agent, begin);
        await TvApp.ReplyAsync(agent, begin);

        var body = await TvPhoneAccessScene.StatusAsync(request, "ok");
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("status", "agentId", "tvId", "transferId", "publicKey");
        body.GetProperty("agentId").GetString().Should().Be(scene.Pc.Slug);
        body.GetProperty("tvId").GetString().Should().Be(TvSharedPc.FoundTv);
        body.GetProperty("transferId").GetGuid().Should().Be(sent.GetProperty("transferId").GetGuid());
        body.GetProperty("publicKey").GetString().Should().Be(TvPhoneAccessScene.PublicKey);
        var row = (await scene.RowsAsync()).Should().ContainSingle().Subject;
        row.Should().Match<TvPhoneAccess>(a => a.TvId == scene.Tv && a.OwnerId == scene.Owner.UserId && a.DeliveryId == a.TransferId && !a.MayHold && a.ProvenAt == null);
    }

    [Theory]
    [InlineData("already_allowed", "already_allowed")]
    [InlineData("busy", "busy")]
    [InlineData("no_screen", "no_screen")]
    [InlineData("tv_not_selected", "tv_not_selected")]
    [InlineData("agent_stopping", "failed")]
    [InlineData(null, "failed")]
    public async Task Begin_WithoutAnOffer_ReportsTheReason_AndKeepsNothing(string? code, string expected)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();

        var request = scene.BeginAsync();
        var begin = await TvPhoneAccessScene.ReceiveBeginAsync(agent);
        await TvApp.ReplyAsync(agent, begin, code is null ? null : TvApp.Failed(code));

        using var response = await app.AdvanceWhilePendingAsync(request);
        (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be(expected);
        (await scene.RowsAsync()).Should().BeEmpty("no outcome of a begin proves anything");
    }

    [Fact]
    public async Task Begin_OnAPcThatDoesNotAnnounceIt_IsUnsupported_AndNothingIsSent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await TvPhoneAccessScene.StatusAsync(scene.BeginAsync(), "offline");
        await using var agent = await TvSharedPc.ConnectAsync(app, scene.Pc, TvPhoneAccessScene.OfTheFormerAgent);

        await TvPhoneAccessScene.StatusAsync(scene.BeginAsync(), "unsupported");

        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task Begin_ForATvOfAnotherFamily_IsUnsupported_AndNothingIsSent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var android = scene with { Tv = await TvPhoneAccessScene.PhoneTvAsync(app, scene.Owner, "android", 'b') };

        await TvPhoneAccessScene.StatusAsync(android.BeginAsync(), "unsupported");

        await scene.NothingElseReachedAsync(agent);
    }

    [Theory]
    [InlineData(false, "samsung")]
    [InlineData(true, "android")]
    public async Task Begin_WhenThePcDrivesAnotherTv_IsNotSelected(bool controlled, string kind)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();

        var request = scene.BeginAsync();
        await TvSharedPc.AnswerSearchAsync(agent, controlled, kind);

        await TvPhoneAccessScene.StatusAsync(request, "tv_not_selected");
        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task Begin_WhileThePcStillHasToDropTheFormerOne_IsRefused()
    {
        var look = new LookAfterHello();
        await using var app = await TvApp.StartAsync(postgres, new() { ConfigureServices = look.Watch });
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAndBeLookedAtAsync(look);
        var dropping = await scene.AddRowAsync(mayHold: true, dropping: true);

        var request = scene.BeginAsync();
        await TvSharedPc.AnswerSearchAsync(agent, controlled: true, kind: "samsung");

        await TvPhoneAccessScene.StatusAsync(request, "drop_pending");
        await scene.NothingElseReachedAsync(agent);
        (await scene.RowsAsync()).Should().ContainSingle().Which.Id.Should().Be(dropping.Id);
    }

    [Fact]
    public async Task Begin_ErasesTheAbandonedDeliveriesOfThePc_AndOnlyThose()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await scene.AddRowAsync(mayHold: false);
        var held = await scene.AddRowAsync(mayHold: true);
        await app.ExecuteSqlAsync("UPDATE tv.tv_phone_access SET begun_at = begun_at - interval '1 hour'");
        await using var agent = await scene.ConnectAsync();

        var transfer = await scene.OpenAsync(agent);

        var rows = await scene.RowsAsync();
        rows.Should().HaveCount(2).And.Contain(a => a.Id == held.Id).And.Contain(a => a.TransferId == transfer);
    }

    [Fact]
    public async Task OnlyTheOwnerOfTheTv_AndOnlyOnAPcThatReachesThem()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var member = await TvSharedPc.PersonAsync(app, "Primo", 141);
        await TvRouteOwnership.ShareAsync(app, scene.Tv, member.UserId);
        await TvSharedPc.ShareAsync(app, scene.Pc, member.UserId);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);

        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.BeginAsync(bearer: member.Login.AccessToken));
        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.PutAsync(transfer, bearer: member.Login.AccessToken));
        // The PC of the administrator was never shared with the owner of the TV.
        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.BeginAsync(TvApp.AgentSlug));
        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.BeginAsync(TvSharedPc.UnknownPc));

        // Who was given the PC takes the permission of a TV of their own to it, but not the delivery of somebody else.
        var theirs = scene with { Owner = member, Tv = await TvPhoneAccessScene.PhoneTvAsync(app, member, "samsung", 'c') };
        await TvPhoneAccessScene.StatusAsync(theirs.PutAsync(transfer), "expired");
        await theirs.OpenAsync(agent);
    }
}
