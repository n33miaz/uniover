using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// As teclas e o texto da TV pelo canal direto: a oferta leva ESCOPOS (<c>pc</c>, <c>tv</c>) que a API confere no instante dela (a
/// permissão e a TV da pessoa), o canal de um convidado nunca derruba o de quem usa o PC, e perder a permissão ou a TV fecha o escopo
/// (ou reabre o canal só com o que sobrou).
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class PcRtcTvTests(PostgresFixture postgres)
{
    private const string Control = "pc.control.v1";
    private const string Rtc = "pc.rtc.v1";
    private const string TvRtc = "tv.rtc.v1";
    private const string FakeSdp =
        "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n";

    private static readonly string[] GuestWithTheTv = ["module:tv", "tv:control"];

    private static readonly string[] PcAndTv = ["pc", "tv"];

    private static readonly string[] TvOnly = ["tv"];

    private static readonly JsonSerializerOptions EventJson = new(JsonSerializerDefaults.Web);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello processado");
        return agent;
    }

    private static Task<FakeAgent> ConnectWithTvAsync(TransportApp app) =>
        ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, TvRtc);

    private static Task<HttpResponseMessage> PostAsync(TransportApp app, string path, object? body, string? token = null) =>
        app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/rtc/{path}", body, token ?? app.Login.AccessToken);

    private static Guid OwnerIdOf(TransportApp app) =>
        Guid.Parse(new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).Subject);

    /// <summary>
    /// Uma TV do agente da casa, com os membros dados (o dono vê todas; o convidado, só as dele). Não é a padrão: a padrão aparece
    /// também para quem nunca teve filiação (o contrato antigo), e aqui a filiação é o que se quer provar.
    /// </summary>
    private static async Task<Guid> SeedTvAsync(TransportApp app, params Guid[] members)
    {
        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
        var now = app.App.Time.GetUtcNow();

        // A aprovação do pareamento já criou a TV deste computador (a padrão, só do dono); ela dá lugar à do cenário.
        await tvs.Tvs.Where(paired => paired.AgentSlug == app.Agent.Slug).ExecuteDeleteAsync(Ct);
        var tv = ConfiguredTv.Create("TV da sala", app.Agent.Slug, isDefault: false, OwnerIdOf(app), now);
        tvs.Tvs.Add(tv);
        foreach (var member in members)
        {
            tvs.TvMembers.Add(TvMember.Create(tv.Id, member, now));
        }

        await tvs.SaveChangesAsync(Ct);
        return tv.Id;
    }

    private static async Task<JsonElement> AnswerOfferAsync(FakeAgent agent)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        var body = command.GetProperty("body");
        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.answer.v1",
            new JsonObject { ["sessionId"] = body.GetProperty("sessionId").GetGuid(), ["sdp"] = "ANSWER-SDP" },
            command.GetProperty("id").GetGuid()));
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        return command;
    }

    private static async Task<(HttpResponseMessage Response, JsonElement Offer)> OfferAsync(
        TransportApp app, FakeAgent agent, object request, string? token = null)
    {
        var posting = PostAsync(app, "offer", request, token);
        var offer = await AnswerOfferAsync(agent);
        return (await posting.WaitAsync(FakeAgent.Patience, Ct), offer);
    }

    private static async Task ExpectCloseAsync(FakeAgent agent, Guid sessionId, string reason)
    {
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be(reason);
    }
}
