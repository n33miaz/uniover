using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcSharing;

/// <summary>What the agent is told about who sent a command: only the account that paired the PC goes with the mark.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcOwnerMarkTests(PostgresFixture postgres)
{
    private static readonly string[] MarkedCapabilities =
        [.. PcSharingApp.Capabilities, "pc.click.v2", "pc.text.v2", "pc.text.v3", "pc.pointer.zoom.v1", "pc.owner.v1"];

    public static TheoryData<string, string, string> Inputs => new()
    {
        { "pointer", "{\"dx\":1,\"dy\":2}", "pc.pointer.v1" },
        { "zoom", "{\"steps\":2}", "pc.pointer.zoom.v1" },
        { "click", "{\"button\":\"LEFT\"}", "pc.click.v1" },
        { "click", "{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\"]}", "pc.click.v2" },
        { "key", "{\"key\":\"ENTER\"}", "pc.key.v1" },
        { "key", "{\"key\":\"TAB\",\"repeat\":2}", "pc.key.v2" },
        { "text", "{\"text\":\"a\"}", "pc.text.v1" },
        { "text", "{\"text\":\"a\",\"erase\":1}", "pc.text.v2" },
        { "text", "{\"text\":\"a\\nb\"}", "pc.text.v3" },
    };

    [Theory]
    [MemberData(nameof(Inputs))]
    public async Task OnlyTheAccountThatPairedThePc_SendsAnInputWithTheMark(string path, string json, string type)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice", MarkedCapabilities);
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);
        await app.ShareAsync(alice, app.Login.AccessToken);
        var body = JsonSerializer.Deserialize<JsonElement>(json);

        var own = await CommandAsync(app, alice, path, body, alice.Bearer);
        var shared = await CommandAsync(app, alice, path, body, member.Login.AccessToken);
        var administrator = await CommandAsync(app, alice, path, body, app.Login.AccessToken);

        own.GetProperty("type").GetString().Should().Be(type);
        Mark(own).Should().BeTrue();
        Mark(shared).Should().BeNull("a member is not the owner");
        Mark(administrator).Should().BeNull("the role gives nothing over the PC of another account");
    }

    [Fact]
    public async Task AnAgentThatDoesNotDeclareIt_NeverReceivesTheMark()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");

        var key = await CommandAsync(app, alice, "key", new { key = "ENTER" }, alice.Bearer);
        var (offer, _, _) = await app.RunAsync(alice.Agent, "rtc/offer", new { sdp = PcSharingApp.FakeSdp }, alice.Bearer, alice.Pc.Id);

        Mark(key).Should().BeNull();
        Mark(offer).Should().BeNull();
    }

    [Fact]
    public async Task WhatIsNotMouseOrKeyboard_GoesWithoutTheMark()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice", MarkedCapabilities);

        Mark(await CommandAsync(app, alice, "media", new { action = "MUTE" }, alice.Bearer)).Should().BeNull();
    }

    [Fact]
    public async Task TheControlChannelOfTheOwnerHasTheMark_AndTheOneOfAMemberDoesNot()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice", MarkedCapabilities);
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen");

        var shared = await OfferAsync(member.Login.AccessToken, new { sdp = PcSharingApp.FakeSdp });
        var own = await OfferAsync(alice.Bearer, new { sdp = PcSharingApp.FakeSdp });
        (await alice.Agent.NextAsync()).GetProperty("type").GetString().Should().Be("pc.rtc.close.v1", "the owner took the channel");
        var parent = own.GetProperty("body").GetProperty("sessionId").GetGuid();
        var screen = await OfferAsync(alice.Bearer, PcSharingApp.AttachedOffer("screen", parent));

        Mark(shared).Should().BeNull();
        Mark(own).Should().BeTrue();
        Mark(screen).Should().BeNull("the channel of the screen carries no input");

        async Task<JsonElement> OfferAsync(string bearer, object body)
        {
            var (offer, status, _) = await app.RunAsync(alice.Agent, "rtc/offer", body, bearer, alice.Pc.Id);
            status.Should().Be(HttpStatusCode.OK);
            return offer;
        }
    }

    private static bool? Mark(JsonElement command) =>
        command.GetProperty("body").TryGetProperty("owner", out var mark) ? mark.GetBoolean() : null;

    private static async Task<JsonElement> CommandAsync(TransportApp app, PcOwner owner, string path, object body, string bearer)
    {
        if (path != "pointer")
        {
            var (command, status, _) = await app.RunAsync(owner.Agent, path, body, bearer, owner.Pc.Id);
            status.Should().Be(HttpStatusCode.NoContent);
            return command;
        }

        // The move has no answer: the route returns as soon as it leaves.
        using var sent = await app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/pointer?pcId={owner.Pc.Id}", bearer, body);
        sent.StatusCode.Should().Be(HttpStatusCode.NoContent);
        return await owner.Agent.NextAsync();
    }
}
