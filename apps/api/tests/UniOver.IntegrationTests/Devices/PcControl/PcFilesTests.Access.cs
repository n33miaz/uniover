using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcFilesTests
{
    // ---- se os arquivos estão ativos, e desligá-los ----

    /// <summary>O agente com os arquivos desligados: só a capacidade de dizer isso.</summary>
    private static string[] TurnedOffCapabilities => [.. BaseCapabilities, "pc.files.access.v1"];

    private static readonly (HttpMethod Method, string Path)[] AccessRoutes = [(HttpMethod.Get, "access"), (HttpMethod.Post, "access/off")];

    private static JsonObject AccessData(string state, string? since = null)
    {
        var body = new JsonObject { ["state"] = state, ["at"] = "2026-11-01T14:00:00Z" };
        if (since is not null)
        {
            body["since"] = since;
        }

        return body;
    }

    [Fact]
    public async Task TheAccess_IsReadAndTurnedOff_WithoutThePasskey_AndWithTheFilesOffOnThePc()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app, TurnedOffCapabilities);

        foreach (var ((method, path), type, state, since) in new[]
        {
            (AccessRoutes[0], "pc.files.access.query.v1", "on", "2026-10-30T09:15:00Z"),
            (AccessRoutes[0], "pc.files.access.query.v1", "on", (string?)null),
            (AccessRoutes[1], "pc.files.access.off.v1", "off", null),
        })
        {
            var asking = SendAsync(app, method, path);
            var command = await AnswerAsync(agent, "pc.files.access.v1", AccessData(state, since));
            using var response = await Within(asking);

            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
            response.Headers.CacheControl!.NoStore.Should().BeTrue();
            command.GetProperty("type").GetString().Should().Be(type);
            command.GetProperty("body").EnumerateObject().Should().BeEmpty();
            var body = await DevicesApp.JsonAsync(response);
            body.GetProperty("state").GetString().Should().Be(state);
            var shown = body.GetProperty("since");
            (shown.ValueKind == JsonValueKind.Null ? null : shown.GetString()).Should()
                .Be(since is null ? null : "2026-10-30T09:15:00+00:00");
        }

        // Nada disto abre a sessão de arquivos: o primeiro pedido de verdade ainda pede a passkey.
        (await FilesTrailAsync(app)).Should().BeEmpty();
        (await FeaturesAsync(app)).Should().Contain("pc.files.access.v1");
    }

    [Fact]
    public async Task TheAccess_DoesNotOpenTheSessionOfTheFiles()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app, [.. FilesCapabilities, "pc.files.access.v1"]);
        var asking = SendAsync(app, HttpMethod.Get, "access");
        await AnswerAsync(agent, "pc.files.access.v1", AccessData("on"));
        using var read = await Within(asking);
        read.StatusCode.Should().Be(HttpStatusCode.OK);

        using var roots = await RootsAsync(app);

        await ExpectProblemAsync(roots, HttpStatusCode.Forbidden, "step-up-required");
    }

    [Fact]
    public async Task TheAccess_OfAnAgentWithoutIt_IsUnsupported_AndNothingIsSent()
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", FilesCapabilities);

        foreach (var (method, path) in AccessRoutes)
        {
            using var response = await SendAsync(app, method, path);
            response.IsSuccessStatusCode.Should().BeFalse(path);
        }

        await NothingReachedAsync(app, agent);
    }

    [Fact]
    public async Task TheAccess_AsksForThePermissionOfTheFiles_AndForTheSwitchOfTheApi()
    {
        await using (var app = await StartAsync())
        {
            var (guest, _, agent) = await GuestWithPcAsync(app, "Alice", PcWithoutFiles);
            await using var _ = agent;
            foreach (var (method, path) in AccessRoutes)
            {
                using var refused = await SendAsync(app, method, path, token: guest.Login.AccessToken);
                refused.StatusCode.Should().Be(HttpStatusCode.Forbidden, path);
            }

            await NothingReachedAsync(app, agent, guest.Login.AccessToken);
        }

        await using var off = await StartAsync((FilesSetting, "false"));
        await using var own = await ConnectAsync(off, TurnedOffCapabilities);
        foreach (var (method, path) in AccessRoutes)
        {
            using var disabled = await SendAsync(off, method, path);
            await ExpectProblemAsync(disabled, HttpStatusCode.Forbidden, "pc-files-disabled");
        }

        (await FeaturesAsync(off)).Should().NotContain("pc.files.access.v1");
        await NothingReachedAsync(off, own);
    }

    [Theory]
    [InlineData("failed", HttpStatusCode.BadGateway, "command-failed")]
    [InlineData("device_denied", HttpStatusCode.Forbidden, "pc-device-denied")]
    public async Task TheAccess_ThatThePcRefuses_IsNeverShownAsOff(string code, HttpStatusCode status, string type)
    {
        await using var app = await StartAsync();
        await using var agent = await ConnectAsync(app, TurnedOffCapabilities);
        var asking = SendAsync(app, HttpMethod.Post, "access/off");
        await AnswerAsync(agent, failure: code);

        using var response = await Within(asking);

        await ExpectProblemAsync(response, status, type);
    }

    [Fact]
    public async Task AMemberOfASharedPc_ReachesNeitherTheFilesNorTheirAccess_AndDoesNotSeeTheCapability()
    {
        string[] capabilities = [.. PcSharingApp.Capabilities, "pc.files.access.v1"];
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice", capabilities);
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "control", "screen", "power");

        foreach (var (method, path) in AccessRoutes.Append((HttpMethod.Get, "roots")))
        {
            using var refused = await app.SendAsync(method, $"{PcSharingApp.Prefix}/files/{path}", member.Login.AccessToken);
            await refused.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "pc-not-shared", path);
        }

        await app.NothingReachedAsync(alice);
        (await app.StatusAsync(member.Login.AccessToken)).Texts("capabilities").Should().NotContain(c => c.StartsWith("pc.files"));
        (await app.StatusAsync(alice.Bearer)).Texts("capabilities").Should().Contain("pc.files.access.v1");
    }
}
