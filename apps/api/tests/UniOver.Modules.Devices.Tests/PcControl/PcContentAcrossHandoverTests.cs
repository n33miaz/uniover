using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Tests.Transport;
using static UniOver.Modules.Devices.Tests.Transport.AgentHubHandoverKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>A reading asked of the first connection of a PC while a new one takes over: the content still reaches who asked.</summary>
public sealed class PcContentAcrossHandoverTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AClipboardReading_SurvivesTheHandover(bool contentBeforeTheHandover)
    {
        var inbox = new PcClipboardInbox(TimeProvider.System);
        var message = PcMessages.ClipboardQuery() with { RequestId = Guid.CreateVersion7() };
        var request = message.RequestId!.Value;
        IDisposable? expected = null;

        await ReadAcrossAHandoverAsync(
            message, inbox, new PcMediaStates(), inbox,
            AgentMessageTypes.PcClipboardV1, """{"text":"copied","at":"2026-11-10T12:00:00Z"}""",
            contentBeforeTheHandover, arrived: () => inbox.Count == 1,
            ask: () => expected = inbox.Expect(Slug, request, Ct));

        inbox.Take(Slug, request).Should().Be("copied");
        expected!.Dispose();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AMediaReading_SurvivesTheHandover(bool contentBeforeTheHandover)
    {
        var media = new PcMediaStates();

        await ReadAcrossAHandoverAsync(
            PcMessages.MediaQuery() with { RequestId = Guid.CreateVersion7() }, media, media, new PcClipboardInbox(TimeProvider.System),
            AgentMessageTypes.PcMediaStateV1,
            """{"status":"paused","title":"song","artist":"band","app":"player.exe","at":"2026-11-10T12:00:00Z"}""",
            contentBeforeTheHandover, arrived: () => media.Get(Slug) is not null);

        media.Get(Slug)!.Title.Should().Be("song");
    }

    /// <summary>The first connection takes the request and answers it; the second one takes over before or after the content.</summary>
    private static async Task ReadAcrossAHandoverAsync(
        OutboundMessage message, IAgentPresenceListener listener, PcMediaStates media, PcClipboardInbox clipboard,
        string type, string body, bool contentBeforeTheHandover, Func<bool> arrived, Action? ask = null)
    {
        var handler = new PcAgentMessageHandler(
            new PcAppsStore(),
            new PcRtcAnswers(TimeProvider.System),
            new PcRtcClosures(new PcRtcSessions(TimeProvider.System), null!, null!, null!, null!, TimeProvider.System),
            new PcVolumeStore(),
            new PcDeviceStates(TimeProvider.System),
            media: media,
            clipboard: clipboard);
        var rig = new Rig(listeners: [listener], handlers: handler);
        var gateway = new AgentGateway(
            rig.Connections,
            new OutboundEnvelopeFactory(new AgentEnvelopeValidator(), new FixedClock(Start)),
            rig.Correlator,
            Options.Create(new DevicesTransportOptions()),
            rig.Time,
            NullLogger<AgentGateway>.Instance);
        var request = message.RequestId!.Value;
        var content = Envelope(type, System.Text.Json.Nodes.JsonNode.Parse(body)!.AsObject(), request);
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);
        ask?.Invoke();
        var asking = gateway.RequestAsync(Slug, message, TimeSpan.FromMinutes(5), Ct);
        await WaitUntil(
            () =>
            {
                lock (old.Sent)
                {
                    return old.Sent.Any(json => json.Contains(request.ToString(), StringComparison.Ordinal));
                }
            },
            "the request to leave by the first connection");

        if (contentBeforeTheHandover)
        {
            old.Push(content);
            await WaitUntil(arrived, "the content to arrive");
        }

        fresh.Push(Hello(handover: true));
        await WaitUntil(() => rig.Connections.IsCurrent(fresh), "the new connection to take over");
        if (!contentBeforeTheHandover)
        {
            old.Push(content);
        }

        old.Push(CommandResult(request));
        (await asking.WaitAsync(TimeSpan.FromSeconds(5), Ct)).Value.Ok.Should().BeTrue();

        await AdvanceUntil(rig, oldRun);
        await Finish(freshRun, fresh);
    }
}
