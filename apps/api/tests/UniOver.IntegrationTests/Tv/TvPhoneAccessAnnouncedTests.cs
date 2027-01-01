using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>An agent declares <c>tv.access.v2</c> only after the API lists it, so the whole path depends on the list (ADR 0062).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessAnnouncedTests(PostgresFixture postgres)
{
    private const string Setting = "Modules:Devices:TvPhoneAccess";

    [Fact]
    public async Task APcThatDeclaresWhatIsListed_GetsThePermission_AndThenTheKeyOfTheWeb_WithNoNewQuestion()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var phone = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await TvSharedPc.ConnectAsync(app, phone.Pc, await DeclaredAsync(app));
        var transfer = await phone.OpenAsync(agent);
        var put = phone.PutAsync(transfer);
        await TvApp.ReplyAsync(agent, await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1"));
        await TvPhoneAccessScene.StatusAsync(put, "ok");
        var scene = new TvOpenScene(phone, null);
        await scene.OpenAndSelectAsync(agent);

        // Each command is the next one the PC sees: nothing asked the TV for another acceptance in between.
        await scene.PressAsync(agent, phone.Tv, scene.Bearer);

        await phone.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task TurnedOff_ItIsNotListed_SoThePcIsToldToUpdate_AndNothingIsSent()
    {
        await using var app = await TvApp.StartAsync(
            postgres, new TvAppOptions { Settings = new Dictionary<string, string?> { [Setting] = "false" } });
        var phone = await TvPhoneAccessScene.SetAsync(app);
        var declared = await DeclaredAsync(app);
        declared.Should().NotContain(c => c.StartsWith("tv.access.", StringComparison.Ordinal)).And.Contain("tv.select.v1");
        await using var agent = await TvSharedPc.ConnectAsync(app, phone.Pc, declared);

        await TvPhoneAccessScene.StatusAsync(phone.BeginAsync(), "unsupported");

        await phone.NothingElseReachedAsync(agent);
    }

    /// <summary>What an agent with every capability says in its <c>hello</c>: of the permission of the phone, only what the API lists.</summary>
    private static async Task<string[]> DeclaredAsync(TvApp app)
    {
        using var response = await app.GetAsync("/api/v1/devices/info");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var listed = (await TvApp.JsonAsync(response)).GetProperty("features").EnumerateArray().Select(f => f.GetString()).ToHashSet();
        return [.. TvPhoneAccessScene.Capable.Where(c => !c.StartsWith("tv.access.", StringComparison.Ordinal) || listed.Contains(c))];
    }
}
