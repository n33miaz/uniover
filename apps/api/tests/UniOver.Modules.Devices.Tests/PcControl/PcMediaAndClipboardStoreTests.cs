using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcMediaAndClipboardStoreTests
{
    private static readonly DateTimeOffset T0 = new(2026, 11, 14, 12, 0, 0, TimeSpan.Zero);

    private static AgentPresenceInfo Presence(string slug, bool connected, DateTimeOffset? helloAt) =>
        new(slug, connected, DateTimeOffset.UnixEpoch, "0.1.0", [], null, null, null, null, helloAt);

    private static PcAgentMessageHandler Handler(PcMediaStates media, PcClipboardInbox clipboard) =>
        new(
            new PcAppsStore(),
            new PcRtcAnswers(TimeProvider.System),
            new PcRtcClosures(new PcRtcSessions(TimeProvider.System), null!, null!, null!, null!, TimeProvider.System),
            new PcVolumeStore(),
            new PcDeviceStates(TimeProvider.System),
            media: media,
            clipboard: clipboard);

    private static InboundMessage Message(string type, string body, Guid? correlationId = null) =>
        new("pc-casa", Guid.CreateVersion7(), type, correlationId, T0, JsonDocument.Parse(body).RootElement.Clone());

    [Fact]
    public async Task TheAgentMessageHandler_KeepsWhatThePcSaysIsPlaying()
    {
        var media = new PcMediaStates();
        var handler = Handler(media, new PcClipboardInbox(TimeProvider.System));

        handler.HandledTypes.Should().Contain([AgentMessageTypes.PcMediaStateV1, AgentMessageTypes.PcClipboardV1]);
        await handler.HandleAsync(
            Message(
                AgentMessageTypes.PcMediaStateV1,
                "{\"status\":\"paused\",\"title\":\"Águas de Março\",\"artist\":\"Elis\",\"app\":\"Spotify.exe\",\"at\":\"2026-11-14T12:00:00Z\"}"),
            TestContext.Current.CancellationToken);

        media.Get("pc-casa").Should().Be(new PcNowPlaying("paused", "Águas de Março", "Elis", "Spotify.exe", T0));
        media.Get("outro").Should().BeNull();
    }

    [Fact]
    public void WhatWasPlaying_IsDropped_WhenTheAgentDropsOrStartsANewConnection()
    {
        var media = new PcMediaStates();
        media.Set("pc-casa", new PcNowPlaying("playing", "t", "a", "app", T0));
        media.OnPresenceChanged(Presence("pc-casa", true, T0));
        media.Get("pc-casa").Should().NotBeNull();
        media.OnPresenceChanged(Presence("pc-casa", false, T0));
        media.Get("pc-casa").Should().BeNull();
    }

    [Fact]
    public async Task TheClipboardText_IsHandedOnlyToTheRequestThatReadIt_AndOnlyOnce()
    {
        var clipboard = new PcClipboardInbox(TimeProvider.System);
        var handler = Handler(new PcMediaStates(), clipboard);
        var mine = Guid.CreateVersion7();
        var other = Guid.CreateVersion7();
        using var pending = clipboard.Expect("pc-casa", mine, TestContext.Current.CancellationToken);

        await handler.HandleAsync(
            Message(AgentMessageTypes.PcClipboardV1, "{\"text\":\"senha\",\"at\":\"2026-11-14T12:00:00Z\"}", mine),
            TestContext.Current.CancellationToken);

        clipboard.Take("pc-casa", other).Should().BeNull("o texto é de outro pedido");
        clipboard.Take("outro", mine).Should().BeNull("o texto é de outro agente");
        clipboard.Take("pc-casa", mine).Should().Be("senha");
        clipboard.Take("pc-casa", mine).Should().BeNull("entregue uma vez só");
    }

    [Fact]
    public async Task AClipboardTextWithNoRequest_IsDiscarded()
    {
        var clipboard = new PcClipboardInbox(TimeProvider.System);
        await Handler(new PcMediaStates(), clipboard).HandleAsync(
            Message(AgentMessageTypes.PcClipboardV1, "{\"text\":\"senha\",\"at\":\"2026-11-14T12:00:00Z\"}"),
            TestContext.Current.CancellationToken);

        clipboard.Count.Should().Be(0);
    }

    [Fact]
    public void AClipboardTextThatWaitedTooLong_CannotBeTaken()
    {
        var time = new FakeTimeProvider(T0);
        var clipboard = new PcClipboardInbox(time);
        var first = Guid.CreateVersion7();
        using var pending = clipboard.Expect("pc-casa", first, TestContext.Current.CancellationToken);
        clipboard.Set("pc-casa", first, "velho");

        time.Advance(PcClipboardInbox.Lifetime + TimeSpan.FromSeconds(1));
        clipboard.Take("pc-casa", first).Should().BeNull();
    }

    [Fact]
    public void ClipboardText_ExpiresWithoutAnyFurtherActivity()
    {
        var time = new FakeTimeProvider(T0);
        var clipboard = new PcClipboardInbox(time);
        var request = Guid.CreateVersion7();
        using var pending = clipboard.Expect("pc-casa", request, TestContext.Current.CancellationToken);
        clipboard.Set("pc-casa", request, "texto temporário");

        time.Advance(PcClipboardInbox.Lifetime);

        clipboard.Count.Should().Be(0);
    }

    [Fact]
    public void ClipboardText_IsForgottenOnCancellation_AndLateDataIsDiscarded()
    {
        var clipboard = new PcClipboardInbox(TimeProvider.System);
        using var cancelled = new CancellationTokenSource();
        var received = Guid.CreateVersion7();
        var awaiting = Guid.CreateVersion7();
        using var receivedRead = clipboard.Expect("pc-casa", received, cancelled.Token);
        using var awaitingRead = clipboard.Expect("pc-casa", awaiting, cancelled.Token);
        clipboard.Set("pc-casa", received, "já chegou");
        clipboard.Count.Should().Be(1);

        cancelled.Cancel();
        clipboard.Set("pc-casa", awaiting, "chegou depois");

        clipboard.Count.Should().Be(0);
    }

    [Fact]
    public void TheClipboardTexts_AreDropped_WhenTheAgentDrops()
    {
        var clipboard = new PcClipboardInbox(TimeProvider.System);
        var first = Guid.CreateVersion7();
        var second = Guid.CreateVersion7();
        using var firstRead = clipboard.Expect("pc-casa", first, TestContext.Current.CancellationToken);
        using var secondRead = clipboard.Expect("outro", second, TestContext.Current.CancellationToken);
        clipboard.Set("pc-casa", first, "a");
        clipboard.Set("outro", second, "b");

        clipboard.OnPresenceChanged(Presence("pc-casa", false, T0));

        clipboard.Count.Should().Be(1, "só os textos do agente que caiu");
    }
}
