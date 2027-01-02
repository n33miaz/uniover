using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>The list of the PCs says which ones take the permission of the phone now (ADR 0062), so the app offers no PC in vain.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessListTests(PostgresFixture postgres)
{
    [Fact]
    public async Task APcThatTakesThePermission_IsListedSo_OnlyWhileItIsConnected()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await ShouldBeAsync(scene, online: false, takes: false);

        await using (await scene.ConnectAsync())
        {
            await ShouldBeAsync(scene, online: true, takes: true);
        }

        await TvApp.WaitUntilAsync(() => app.Presence.Get(scene.Pc.Slug) is not { Connected: true }, "the PC left");
        await ShouldBeAsync(scene, online: false, takes: false);
    }

    [Fact]
    public async Task APcOfAFormerVersion_IsListedOnline_AndWithoutIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);

        await using var agent = await TvSharedPc.ConnectAsync(app, scene.Pc, TvPhoneAccessScene.OfTheFormerAgent);

        await ShouldBeAsync(scene, online: true, takes: false);
    }

    private static async Task ShouldBeAsync(TvPhoneAccessScene scene, bool online, bool takes)
    {
        var pc = (await TvSharedPc.ListedAsync(scene.App, scene.Pc.Slug, scene.Owner.Login.AccessToken))!.Value;
        pc.GetProperty("online").GetBoolean().Should().Be(online);
        pc.GetProperty("takesPermission").GetBoolean().Should().Be(takes);
    }
}
