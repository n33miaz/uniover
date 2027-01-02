using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Two people with a record of the same TV and the same PC (ADR 0062): each ends only what they began, and who proves the TV has it.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessOwnersTests(PostgresFixture postgres)
{
    private const string DropType = "tv.access.drop.v2";
    private const string PutType = "tv.access.put.v1";

    [Theory]
    [InlineData("begin")]
    [InlineData("no answer")]
    [InlineData("refused")]
    public async Task WhoDropsTheirOwnDelivery_LeavesThePermissionOfTheOther(string when)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, theirs) = await TwoOwnersAsync(app);
        var given = await scene.AddRowAsync(mayHold: true);
        await using var agent = await scene.ConnectAsync();
        var transfer = await theirs.OpenAsync(agent);
        if (when != "begin")
        {
            var put = theirs.PutAsync(transfer);
            var sent = await TvPhoneAccessScene.ReceiveAsync(agent, PutType);
            if (when == "refused")
            {
                await TvApp.ReplyAsync(agent, sent, TvApp.Failed("phone_permission_refused"));
                await TvPhoneAccessScene.StatusAsync(put, "phone_permission_refused");
            }
            else
            {
                using var unanswered = await app.AdvanceWhilePendingAsync(put);
                (await TvApp.JsonAsync(unanswered)).GetProperty("status").GetString().Should().Be("unknown");
            }
        }

        var request = theirs.DropAsync();
        var drop = await TvPhoneAccessScene.ReceiveAsync(agent, DropType);
        drop.GetProperty("body").GetProperty("transferId").GetGuid().Should().Be(transfer).And.NotBe(given.DeliveryId);
        await TvApp.ReplyAsync(agent, drop);

        await TvPhoneAccessScene.StatusAsync(request, "ok");
        (await scene.RowsAsync()).Should().ContainSingle().Which.Should().Match<TvPhoneAccess>(a => a.Id == given.Id && a.DropAt == null);
        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task WhoProvesTheTv_ReplacesThePermissionOfTheOther_WhoseDropTouchesNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, theirs) = await TwoOwnersAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await using var agent = await scene.ConnectAsync();
        var transfer = await theirs.OpenAsync(agent);
        var put = theirs.PutAsync(transfer);
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, PutType));
        await TvPhoneAccessScene.StatusAsync(put, "ok");

        await TvPhoneAccessScene.ShouldBeNotFoundAsync(scene.DropAsync());

        (await scene.RowsAsync()).Should().ContainSingle().Which.Should().Match<TvPhoneAccess>(
            a => a.DeliveryId == transfer && a.ProvenAt != null && a.DropAt == null);
        await scene.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task ADropThatThePcDidNotConfirm_HoldsBackOnlyWhoAskedForIt()
    {
        var look = new LookAfterHello();
        await using var app = await TvApp.StartAsync(postgres, new() { ConfigureServices = look.Watch });
        var (scene, theirs) = await TwoOwnersAsync(app);
        await using var agent = await scene.ConnectAndBeLookedAtAsync(look);
        var dropping = await theirs.AddRowAsync(mayHold: true, dropping: true);

        var transfer = await scene.OpenAsync(agent);
        var put = scene.PutAsync(transfer);
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, PutType));

        await TvPhoneAccessScene.StatusAsync(put, "ok");
        (await scene.RowsAsync()).Should().HaveCount(2).And.Contain(a => a.Id == dropping.Id && a.DropAt != null);
    }

    [Fact]
    public async Task Begin_WithThePermissionOfTheOther_SaysOnlyThatThePcHasOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (scene, theirs) = await TwoOwnersAsync(app);
        await scene.AddRowAsync(mayHold: true);
        await using var agent = await scene.ConnectAsync();

        var request = theirs.BeginAsync();
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveBeginAsync(agent), TvApp.Failed("already_allowed"));

        var body = await TvPhoneAccessScene.StatusAsync(request, "already_allowed");
        body.EnumerateObject().Where(p => p.Value.ValueKind != System.Text.Json.JsonValueKind.Null).Select(p => p.Name)
            .Should().Equal("status");
        await TvPhoneAccessScene.ShouldBeNotFoundAsync(theirs.DropAsync());
    }

    /// <summary>The PC of the first is shared with the second, and each has a record of the TV that the PC drives.</summary>
    private static async Task<(TvPhoneAccessScene Scene, TvPhoneAccessScene Theirs)> TwoOwnersAsync(TvApp app)
    {
        var scene = await TvPhoneAccessScene.SetAsync(app);
        var member = await TvSharedPc.PersonAsync(app, "Primo", 141);
        await TvSharedPc.ShareAsync(app, scene.Pc, member.UserId);
        return (scene, scene with { Owner = member, Tv = await TvPhoneAccessScene.PhoneTvAsync(app, member, "samsung", 'c') });
    }
}
