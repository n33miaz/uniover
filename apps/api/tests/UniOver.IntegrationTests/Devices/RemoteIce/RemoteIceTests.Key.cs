using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.RemoteIce;

public sealed partial class RemoteIceTests
{
    // ---- the key ----

    [Fact]
    public async Task TheKeyIsShort_NeverStored_AndNeitherItNorTheProviderKeyAreInTheTrailOrTheLogs()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var text = await response.Content.ReadAsStringAsync(Ct);
        text.Should().NotContain("null").And.NotContain(ProviderKeyId).And.NotContain(ProviderToken);
        var answer = JsonDocument.Parse(text).RootElement;
        var relay = answer.GetProperty("iceServers")[1];
        (relay.GetProperty("username").GetString(), relay.GetProperty("credential").GetString()).Should().Be(("user-zeta-1", "secret-zeta-1"));
        answer.GetProperty("expiresInSeconds").GetInt32().Should().BeInRange(90, 930);

        var asked = provider.Issues.Should().ContainSingle().Subject;
        asked.Path.Should().Be($"/v1/turn/keys/{ProviderKeyId}/credentials/generate-ice-servers");
        asked.Authorization.Should().Be($"Bearer {ProviderToken}");
        var issued = (await TrailAsync(app)).Should().ContainSingle().Subject;
        issued.AgentId.Should().Be(app.Agent.Id);
        var sent = JsonDocument.Parse(asked.Body).RootElement;
        sent.GetProperty("ttl").GetInt32().Should().Be(answer.GetProperty("expiresInSeconds").GetInt32());
        sent.GetProperty("customIdentifier").GetString().Should().Be(issued.PairingId!.Value.ToString("N"), "only the id of the line of the trail");

        // The channel of the offer that names the key ends it: the address of the cancellation carries the user name.
        var channel = await OpenChannelAsync(app, agent, replacing: true, grant: answer.GetProperty("grantId").GetGuid());
        await CloseAsync(app, agent, channel);
        await WaitForRevokedAsync(app, 1);

        var written = JsonSerializer.Serialize(await TrailAsync(app)) + string.Join('\n', app.App.Logs.Lines) + string.Join('\n', app.App.Logs.Scopes);
        written.Should().NotContain("user-zeta").And.NotContain("secret-zeta").And.NotContain(ProviderKeyId).And.NotContain(ProviderToken)
            .And.NotContain("fingerprint:sha-256");
    }

    [Fact]
    public async Task ATvChannelOpenedInBetween_TakesNoKey_AndClosingItCancelsNone()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app, WithTv);
        await PrepareAsync(app, agent);
        var first = await GrantAsync(app);

        var tv = await OpenChannelAsync(app, agent, replacing: true, scopes: TvOnly);
        await CloseAsync(app, agent, tv);

        // Were the key lost to the TV, this offer would be refused.
        await CloseAsync(app, agent, await OpenChannelAsync(app, agent, grant: first));
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Fact]
    public async Task AnOfferWithoutTheId_TakesNoKey_AndEachChannelEndsTheOneItNamed()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var first = await GrantAsync(app);

        // An offer without the id, of the same login and PC, takes no key.
        await CloseAsync(app, agent, await OpenChannelAsync(app, agent, replacing: true));
        await OpenChannelAsync(app, agent, grant: first);
        await OpenChannelAsync(app, agent, replacing: true, grant: await GrantAsync(app));
        await WaitForRevokedAsync(app, 1);

        provider.Revoked.Should().Equal("user-zeta-1");
        var trail = await TrailAsync(app);
        trail.Single(r => r.Event == PairingEvents.PcRemoteIceRevoked).PairingId.Should().Be(first);
    }

    [Fact]
    public async Task AnIdThatCannotBeUsed_GetsTheSameAnswerWhateverTheReason_AndTheOfferNeverLeaves()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var another = await app.App.LoginAsync();
        var used = await GrantAsync(app);
        var channel = await OpenChannelAsync(app, agent, replacing: true, grant: used);
        var waiting = await GrantAsync(app);

        var answers = new List<string>();
        foreach (var (token, grant) in new[] { (null, used), (null, Guid.NewGuid()), (another.AccessToken, waiting) })
        {
            using var refused = await OfferAsync(app, token, grant);
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
            var problem = await DevicesApp.JsonAsync(refused);
            answers.Add($"{problem.GetProperty("type")} {problem.GetProperty("title")} {problem.TryGetProperty("detail", out _)}");
        }

        answers.Distinct().Should().ContainSingle().Which.Should().Contain("remote-ice-grant");

        // The next message to the agent is the close: no refused offer reached it, and the open channel was not replaced.
        await CloseAsync(app, agent, channel);
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Fact]
    public async Task WhenThePcRefusesTheDevice_TheTvGoesOnWithoutTheKey()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app, WithTv);
        await CloseAsync(app, agent, await PrepareAsync(app, agent));
        var posting = OfferAsync(app, grant: await GrantAsync(app), scopes: PcAndTv);
        var refused = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1",
            new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "device_denied", ["message"] = "no" } },
            refused.GetProperty("id").GetGuid()));
        var retried = (await agent.ReceiveAsync())!.Value;
        var (id, sessionId) = (retried.GetProperty("id").GetGuid(), retried.GetProperty("body").GetProperty("sessionId").GetGuid());
        await agent.SendTextAsync(agent.Envelope("pc.rtc.answer.v1", new JsonObject { ["sessionId"] = sessionId, ["sdp"] = "ANSWER" }, id));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal(TvOnly);
        await WaitForRevokedAsync(app, 1);
    }

    [Fact]
    public async Task AnOfferWithoutThePc_CannotNameAKey()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);

        using var response = await OfferAsync(app, grant: Guid.NewGuid(), scopes: TvOnly);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync(Ct)).Should().Contain("iceGrantId");
    }

    [Fact]
    public async Task WhenTheProviderFails_TheAnswerSaysSo_AndThePlaceStaysTaken()
    {
        using var provider = new FakeProvider { Broken = true };
        await using var app = await StartAsync(provider, ("PerAccountPerDay", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var failed = await AskAsync(app);
        provider.Broken = false;
        using var again = await AskAsync(app);

        await ShouldRefuseAsync(failed, HttpStatusCode.BadGateway, "remote-ice-failed");
        (await failed.Content.ReadAsStringAsync(Ct)).Should().NotContain("detail-zeta");
        await ShouldRefuseAsync(again, HttpStatusCode.TooManyRequests, "remote-ice-quota");
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal(
            "pc_remote_ice_issued", "pc_remote_ice_failed", "pc_remote_ice_quota_stopped");
    }
}
