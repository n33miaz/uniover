using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcSharing;

/// <summary>What a member of a shared PC reaches, route by route, and how the access ends (ADR 0050).</summary>
[Collection(PostgresGroup.Name)]
public sealed partial class PcMemberAccessTests(PostgresFixture postgres)
{
    private const string Owner = "owner";

    /// <summary>
    /// What each route asks of a member, written out on purpose: a new route under <c>/api/v1/pc</c> fails the test until somebody
    /// decides here (and in the code) what it is. The routes about the sharing itself name the PC in the path and are apart.
    /// </summary>
    private static readonly Dictionary<string, (string Needs, object? Body)> Routes = new()
    {
        ["GET /api/v1/pc/status"] = ("control", null),
        ["GET /api/v1/pc/now-playing"] = ("control", null),
        ["POST /api/v1/pc/clipboard/read"] = (Owner, null),
        ["POST /api/v1/pc/clipboard/write"] = ("control", new { text = "texto" }),
        ["POST /api/v1/pc/pointer"] = ("control", new { dx = 1, dy = 1 }),
        ["POST /api/v1/pc/click"] = ("control", new { button = "LEFT" }),
        ["POST /api/v1/pc/key"] = ("control", new { key = "ENTER" }),
        ["POST /api/v1/pc/key/release"] = ("control", new { key = "ALT" }),
        ["POST /api/v1/pc/text"] = ("control", new { text = "abc" }),
        ["POST /api/v1/pc/media"] = ("control", new { action = "MUTE" }),
        ["POST /api/v1/pc/zoom"] = ("control", new { steps = 1 }),
        ["POST /api/v1/pc/volume"] = ("control", new { level = 10 }),
        ["POST /api/v1/pc/power"] = ("power", new { action = "LOCK" }),
        ["POST /api/v1/pc/apps/{appId}/launch"] = ("control", null),
        ["GET /api/v1/pc/power/lid"] = (Owner, null),
        ["POST /api/v1/pc/power/lid"] = (Owner, new { ac = "sleep" }),
        ["GET /api/v1/pc/files/roots"] = (Owner, null),
        ["POST /api/v1/pc/files/list"] = (Owner, new { }),
        ["POST /api/v1/pc/files/change"] = (Owner, new { }),
        ["POST /api/v1/pc/files/put"] = (Owner, new { }),
        ["POST /api/v1/pc/files/get"] = (Owner, new { }),
        ["POST /api/v1/pc/files/cancel"] = (Owner, new { }),
        ["GET /api/v1/pc/files/access"] = (Owner, null),
        ["POST /api/v1/pc/files/access/off"] = (Owner, null),
        ["POST /api/v1/pc/rtc/ice"] = (Owner, null),
        ["POST /api/v1/pc/rtc/offer"] = ("control", new { sdp = PcSharingApp.FakeSdp }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/candidates"] = ("control", new { }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/usage"] = ("control", new { totalSeconds = 1 }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/extend"] = ("screen", new { parentSessionId = Guid.NewGuid() }),
        ["POST /api/v1/pc/rtc/{sessionId:guid}/close"] = ("control", null),
    };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task EveryRouteOfThePc_ServesAMemberOnlyWithinTheScopes()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var mapped = app.App.Services.GetServices<EndpointDataSource>().SelectMany(s => s.Endpoints).OfType<RouteEndpoint>()
            .Where(r => r.RoutePattern.RawText!.StartsWith("/api/v1/pc/", StringComparison.Ordinal))
            .Where(r => !r.RoutePattern.RawText!.StartsWith("/api/v1/pc/pcs/", StringComparison.Ordinal)
                && r.RoutePattern.RawText != PcSharingApp.AcceptUrl)
            .SelectMany(r => r.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Select(m => $"{m} {r.RoutePattern.RawText}"))
            .Distinct();
        mapped.Should().BeEquivalentTo(Routes.Keys, "a new route has to say what it asks of a member");

        foreach (var scopes in new[] { new[] { "control" }, ["control", "screen"], ["control", "power"], ["control", "screen", "power"] })
        {
            var member = await app.PersonAsync("Bruno");
            await app.ShareAsync(alice, member.Login.AccessToken, scopes);
            foreach (var (route, (needs, body)) in Routes.Where(r => !scopes.Contains(r.Value.Needs)))
            {
                var parts = route.Split(' ');
                var path = parts[1].Replace("{sessionId:guid}", Guid.NewGuid().ToString(), StringComparison.Ordinal);
                foreach (var query in new[] { "", $"?pcId={alice.Pc.Id}" })
                {
                    using var refused = await app.SendAsync(new HttpMethod(parts[0]), path + query, member.Login.AccessToken, body);
                    await refused.ShouldBeProblemAsync(
                        HttpStatusCode.Forbidden, "pc-not-shared",
                        $"{route}{query} with {string.Join(',', scopes)}");
                }
            }

            await app.NothingReachedAsync(alice);
        }
    }

    [Fact]
    public async Task WithinTheScopes_TheCommandsOfAMemberReachThePc()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");

        foreach (var (path, body, type) in new (string, object, string)[]
        {
            ("click", new { button = "LEFT" }, "pc.click.v1"),
            ("media", new { action = "MUTE" }, "pc.media.v1"),
            ("power", new { action = "LOCK" }, "pc.power.v1"),
            ("power", new { action = "SHUTDOWN", confirm = true }, "pc.power.v1"),
        })
        {
            var (command, status, _) = await app.RunAsync(alice.Agent, path, body, member.Login.AccessToken, alice.Pc.Id);
            command.GetProperty("type").GetString().Should().Be(type);
            ((int)status).Should().BeInRange(200, 204);
        }

        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);
        var (screen, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken, control);
        var (extended, extension, _) = await app.RunAsync(
            alice.Agent, $"rtc/{screen}/extend", new { parentSessionId = control }, member.Login.AccessToken, alice.Pc.Id);
        extension.Should().Be(HttpStatusCode.OK);
        extended.GetProperty("type").GetString().Should().Be("pc.rtc.extend.v1");
    }

    [Theory]
    [InlineData("screen")]
    [InlineData("files")]
    public async Task TheDirectChannelOfAMember_NeverCarriesWhatWasNotShared(string scope)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);

        foreach (var query in new[] { "", $"?pcId={alice.Pc.Id}" })
        {
            using var refused = await app.SendAsync(
                HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/offer{query}", member.Login.AccessToken,
                PcSharingApp.AttachedOffer(scope, control));
            await refused.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "pc-direct-forbidden");
        }

        await app.NothingReachedAsync(alice);
    }

    [Fact]
    public async Task TheStatusOfASharedPc_SaysOnlyWhatTheScopesReach()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);

        var capabilities = (await app.StatusAsync(member.Login.AccessToken)).Texts("capabilities");

        capabilities.Should().Contain("pc.key.v2").And.Contain("pc.rtc.v1");
        capabilities.Should().NotContain(c => c.StartsWith("pc.power") || c.StartsWith("pc.files") || c.StartsWith("pc.screen"));
        (await app.StatusAsync(alice.Bearer)).Texts("capabilities")
            .Should().Contain("pc.power.v2").And.Contain("pc.files.v1").And.Contain("pc.screen.v1");
    }

    [Fact]
    public async Task WithoutANamedPc_AnOwnOneAlwaysWins_EvenWhenOnlyTheSharedOneIsOn()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var bruno = await app.OwnerAsync("Bruno");
        await app.ShareAsync(alice, bruno.Bearer);

        var (_, status, _) = await app.RunAsync(bruno.Agent, "key", new { key = "ENTER" }, bruno.Bearer);
        status.Should().Be(HttpStatusCode.NoContent);
        var listed = (await app.StatusAsync(bruno.Bearer)).GetProperty("pcs").EnumerateArray()
            .Select(p => (p.GetProperty("agentId").GetGuid(), p.GetProperty("shared").GetBoolean(), p.GetProperty("current").GetBoolean()));
        listed.Should().BeEquivalentTo([(bruno.Pc.Id, false, true), (alice.Pc.Id, true, false)]);

        await bruno.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(bruno.Pc.Slug)?.Connected == false, "queda registrada");
        using (var offline = await app.SendAsync(HttpMethod.Post, "/api/v1/pc/key", bruno.Bearer, new { key = "ENTER" }))
        {
            offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        await app.NothingReachedAsync(alice);
        var (named, reached, _) = await app.RunAsync(alice.Agent, "key", new { key = "ENTER" }, bruno.Bearer, alice.Pc.Id);
        reached.Should().Be(HttpStatusCode.NoContent);
        named.GetProperty("target").GetString().Should().Be($"agent:{alice.Pc.Slug}");
    }

    private static string TypeOf(JsonElement message) => message.GetProperty("type").GetString()!;
}
