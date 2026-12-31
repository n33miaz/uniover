using System.Net;
using System.Text;
using AwesomeAssertions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteIce;
using UniOver.Modules.Devices.Tests.PresenceService;
using UniOver.Tests.Support;
using Xunit;

namespace UniOver.Modules.Devices.Tests.RemoteIce;

/// <summary>The adapter of the provider over a fake transport, the keys in memory and the limits of the configuration.</summary>
public sealed class RemoteIceUnitTests
{
    private static readonly DateTimeOffset T0 = new(2026, 12, 30, 12, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class Transport(Func<HttpResponseMessage> answer) : HttpMessageHandler
    {
        public Uri? Asked { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Asked = request.RequestUri;
            return Task.FromResult(answer());
        }
    }

    private sealed class Monitor(DevicesModuleOptions value) : IOptionsMonitor<DevicesModuleOptions>
    {
        public DevicesModuleOptions CurrentValue => value;

        public DevicesModuleOptions Get(string? name) => value;

        public IDisposable? OnChange(Action<DevicesModuleOptions, string?> listener) => null;
    }

    private static CloudflareIceProvider Provider(HttpMessageHandler transport, string keyId = "key", string apiToken = "token",
        CapturingLogger<CloudflareIceProvider>? logger = null)
    {
        var client = new HttpClient(transport);
        CloudflareIceProvider.Configure(client);
        return new CloudflareIceProvider(client, new Monitor(new() { RemoteIce = new() { Enabled = true, KeyId = keyId, ApiToken = apiToken } }), logger ?? new());
    }

    /// <summary>Values, all invented, that a header or an address does not accept.</summary>
    public static TheoryData<string> Malformed =>
        ["value-zeta\n", "value-zeta\r\nX-Other: 1", "value-zet\u00e3", "value zeta", "value-zeta\0", "value-zeta\ud800",
        "\n=", "   =", "=="];

    private static HttpResponseMessage Json(string body, HttpStatusCode status = HttpStatusCode.Created) =>
        new(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    [Theory]
    [InlineData("""{"iceServers":[{"urls":["turn:a.test"],"username":"u","credential":"c"}]}""", true)]
    [InlineData("""{"iceServers":[{"urls":["stun:a.test"]}]}""", false)]
    [InlineData("""{"iceServers":[{"urls":[],"username":"u","credential":"c"}]}""", false)]
    [InlineData("""{"iceServers":[{"urls":["turn:a.test"],"username":"u","credential":"c"},{"urls":["turn:b.test"],"username":"v","credential":"d"}]}""", false)]
    [InlineData("""{"iceServers":[null]}""", false)]
    [InlineData("""{"iceServers":null}""", false)]
    [InlineData("""{"iceServers":"text"}""", false)]
    [InlineData("null", false)]
    [InlineData("not json", false)]
    public async Task OnlyAnAnswerWithExactlyOneKey_IsUsed(string body, bool used)
    {
        using var transport = new Transport(() => Json(body));
        (await Provider(transport).IssueAsync(Guid.NewGuid(), TimeSpan.FromSeconds(90), Ct) is not null).Should().Be(used);
    }

    [Fact]
    public async Task AFailureOfTheProvider_IsAValueAndNotAnException()
    {
        using var refused = new Transport(() => Json("{}", HttpStatusCode.Forbidden));
        using var broken = new Transport(() => throw new HttpRequestException("no route"));
        using var slow = new Transport(() => throw new TaskCanceledException("timeout"));
        using var unexpected = new Transport(() => throw new FormatException("The format of value 'token' is invalid."));
        foreach (var transport in new[] { refused, broken, slow, unexpected })
        {
            (await Provider(transport).IssueAsync(Guid.NewGuid(), TimeSpan.FromSeconds(90), Ct)).Should().BeNull();
            (await Provider(transport).RevokeAsync("u", Ct)).Should().BeFalse();
        }

        using var page = new Transport(() => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("<html>", Encoding.UTF8, "text/html") });
        (await Provider(page).IssueAsync(Guid.NewGuid(), TimeSpan.FromSeconds(90), Ct)).Should().BeNull();
    }

    [Theory]
    [InlineData("refused", "HTTP 403", "HTTP 403")]
    [InlineData("dns", "HttpRequestException", "HttpRequestException")]
    [InlineData("timeout", "TaskCanceledException", "TaskCanceledException")]
    [InlineData("body", "JsonException", null)]
    [InlineData("keyless", "HTTP 201", null)]
    public async Task AFailureOfTheProvider_LogsTheOperationAndTheCause_AndNothingElse(string failure, string issueCause, string? revokeCause)
    {
        using var transport = new Transport(() => failure switch
        {
            "refused" => Json("""{"error":"message-zeta"}""", HttpStatusCode.Forbidden),
            "dns" => throw new HttpRequestException("message-zeta"),
            "timeout" => throw new TaskCanceledException("message-zeta"),
            "body" => Json("message-zeta"),
            _ => Json("""{"iceServers":[{"urls":["stun:zeta.test"]}]}"""),
        });
        var logger = new CapturingLogger<CloudflareIceProvider>();
        var provider = Provider(transport, keyId: "key-zeta", apiToken: "token-zeta", logger: logger);

        await provider.IssueAsync(Guid.NewGuid(), TimeSpan.FromSeconds(90), Ct);
        await provider.RevokeAsync("user-zeta", Ct);

        // A cancellation reads no body: an answer of success is enough for it.
        (string Operation, string? Cause)[] expected = [("issue", issueCause), ("revocation", revokeCause)];
        logger.Entries.Should().Equal(expected.Where(e => e.Cause is not null)
            .Select(e => (LogLevel.Warning, $"Relay key {e.Operation} failed ({e.Cause}).")));
    }

    [Fact]
    public async Task ACancellationOfTheCaller_IsNotLoggedAsAFailure()
    {
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();
        using var transport = new Transport(() => throw new TaskCanceledException());
        var logger = new CapturingLogger<CloudflareIceProvider>();

        var issue = () => Provider(transport, logger: logger).IssueAsync(Guid.NewGuid(), TimeSpan.FromSeconds(90), cancelled.Token);

        await issue.Should().ThrowAsync<OperationCanceledException>();
        logger.Entries.Should().BeEmpty();
    }

    [Theory]
    [MemberData(nameof(Malformed))]
    public async Task AMalformedKeyIdOrToken_AsksNothingOfTheProvider_AndThrowsNothing(string value)
    {
        using var transport = new Transport(() => Json("""{"iceServers":[{"urls":["turn:a.test"],"username":"u","credential":"c"}]}"""));
        foreach (var provider in new[] { Provider(transport, apiToken: value), Provider(transport, keyId: value), Provider(transport, keyId: "..") })
        {
            (await provider.IssueAsync(Guid.NewGuid(), TimeSpan.FromSeconds(90), Ct)).Should().BeNull();
            (await provider.RevokeAsync("u", Ct)).Should().BeFalse();
        }

        transport.Asked.Should().BeNull();
    }

    [Theory]
    [MemberData(nameof(Malformed))]
    public async Task TheStartNamesTheMalformedOption_NeverItsValue_AndGoesOn(string value)
    {
        foreach (var (option, other, ice) in new[]
        {
            ("ApiToken", "KeyId", new RemoteIceOptions { KeyId = "key", ApiToken = value }),
            ("KeyId", "ApiToken", new RemoteIceOptions { KeyId = value, ApiToken = "token" }),
        })
        {
            var options = new DevicesModuleOptions { RemoteIce = ice };
            DevicesModuleOptions.IsValid(options).Should().BeTrue("the API still starts");
            var logger = new CapturingLogger<RemoteIceStartupNotice>();

            await new RemoteIceStartupNotice(new Monitor(options), logger).StartAsync(Ct);

            logger.Entries.Should().ContainSingle().Which.Message.Should().Contain($"RemoteIce:{option} ").And.NotContain(other).And.NotContain("zet");
        }
    }

    [Theory]
    [InlineData("0123456789abcdef0123456789abcdef", "abc-DEF_1.2~3+4/5==")]
    [InlineData("", "")]
    [InlineData("key", " ")]
    public async Task AWellFormedOrMissingKey_GivesNoWarning(string keyId, string apiToken)
    {
        var logger = new CapturingLogger<RemoteIceStartupNotice>();
        var options = new DevicesModuleOptions { RemoteIce = new() { KeyId = keyId, ApiToken = apiToken } };

        await new RemoteIceStartupNotice(new Monitor(options), logger).StartAsync(Ct);

        logger.Entries.Should().BeEmpty();
        options.RemoteIce.HasKey.Should().Be(keyId.Length > 3);
    }

    [Fact]
    public async Task TheUserNameIsEscaped_InTheAddressOfTheCancellation()
    {
        using var transport = new Transport(() => new HttpResponseMessage(HttpStatusCode.NoContent));
        (await Provider(transport).RevokeAsync("a/b?c", Ct)).Should().BeTrue();
        transport.Asked!.AbsoluteUri.Should().Be("https://rtc.live.cloudflare.com/v1/turn/keys/key/credentials/a%2Fb%3Fc/revoke");
    }

    [Fact]
    public void TheTextOfAKey_NeverShowsIt()
    {
        new RemoteIceServer(["turn:a.test"], "user-zeta", "secret-zeta").ToString().Should().NotContain("zeta");
        new RemoteIceLease(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "user-zeta", T0).ToString().Should().NotContain("zeta");
    }

    [Fact]
    public void AKeyIsTakenOnlyByAPcChannelOfTheSameAccountLoginAndPc_AndOnlyOnce()
    {
        var time = new FakeTimeProvider(T0);
        var leases = new RemoteIceLeases(time);
        var (grant, user, family, pc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        leases.Hold(new RemoteIceLease(grant, user, family, pc, "u", T0.AddMinutes(1)));
        var sessions = new PcRtcSessions(time, leases);

        foreach (var (u, f, p, scopes) in new[]
        {
            (Guid.NewGuid(), family, pc, PcRtcScopes.Pc), (user, Guid.NewGuid(), pc, PcRtcScopes.Pc), (user, family, Guid.NewGuid(), PcRtcScopes.Pc),
            (user, family, pc, PcRtcScopes.Tv), (user, family, pc, PcRtcScopes.Screen), (user, family, pc, PcRtcScopes.Files),
        })
        {
            var foreign = sessions.Open(u, p, "pc", f, scopes);
            sessions.TakeRelayKey(foreign.Id, grant).Should().BeFalse();
            sessions.TakeOwned(foreign.Id, u);
        }

        var (first, second) = (sessions.Open(user, pc, "pc", family), sessions.Open(user, pc, "pc", family, PcRtcScopes.Pc | PcRtcScopes.Tv));
        sessions.TakeRelayKey(second.Id, Guid.NewGuid()).Should().BeFalse();
        sessions.TakeRelayKey(second.Id, grant).Should().BeTrue();
        sessions.TakeRelayKey(first.Id, grant).Should().BeFalse("a key serves one channel");
        sessions.TakeRelayKey(second.Id, grant).Should().BeFalse("and once");
        sessions.TakeOwned(first.Id, user);
        leases.Ended.TryRead(out _).Should().BeFalse("only the channel that took it ends it");
        sessions.TakeOwned(second.Id, user);
        leases.Ended.TryRead(out var ended).Should().BeTrue();
        ended!.Username.Should().Be("u");
    }

    [Fact]
    public void AChannelAlreadyClosed_TakesNoKey()
    {
        var time = new FakeTimeProvider(T0);
        var leases = new RemoteIceLeases(time);
        var (grant, user, family, pc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        leases.Hold(new RemoteIceLease(grant, user, family, pc, "u", T0.AddMinutes(1)));
        var sessions = new PcRtcSessions(time, leases);
        var closed = sessions.Open(user, pc, "pc", family);
        sessions.TakeOwned(closed.Id, user);

        sessions.TakeRelayKey(closed.Id, grant).Should().BeFalse();
        sessions.TakeRelayKey(sessions.Open(user, pc, "pc", family).Id, grant).Should().BeTrue("it was not spent");
    }

    [Fact]
    public async Task OffersAtTheSameTime_NeverShareAKey()
    {
        var time = new FakeTimeProvider(T0);
        var leases = new RemoteIceLeases(time);
        var (grant, user, family, pc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        leases.Hold(new RemoteIceLease(grant, user, family, pc, "u", T0.AddMinutes(1)));
        var sessions = new PcRtcSessions(time, leases);

        var taken = await Task.WhenAll(Enumerable.Range(0, 16).Select(_ => Task.Run(
            () => sessions.TakeRelayKey(sessions.Open(user, pc, "pc", family).Id, grant), Ct)));

        taken.Count(t => t).Should().Be(1);
    }

    [Fact]
    public void AnExpiredKey_IsNotTaken()
    {
        var time = new FakeTimeProvider(T0);
        var leases = new RemoteIceLeases(time);
        var (grant, user, family, pc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        leases.Hold(new RemoteIceLease(grant, user, family, pc, "u", T0.AddMinutes(1)));
        var sessions = new PcRtcSessions(time, leases);
        time.Advance(TimeSpan.FromMinutes(1));

        sessions.TakeRelayKey(sessions.Open(user, pc, "pc", family).Id, grant).Should().BeFalse();
    }

    [Fact]
    public void AnExpiredKey_IsNotCancelled()
    {
        var time = new FakeTimeProvider(T0);
        var leases = new RemoteIceLeases(time);
        var (grant, user, family, pc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        leases.Hold(new RemoteIceLease(grant, user, family, pc, "u", T0.AddMinutes(1)));
        var sessions = new PcRtcSessions(time, leases);
        var channel = sessions.Open(user, pc, "pc", family);
        sessions.TakeRelayKey(channel.Id, grant).Should().BeTrue();
        time.Advance(TimeSpan.FromMinutes(1));
        sessions.TakeOwned(channel.Id, user);
        leases.Ended.TryRead(out _).Should().BeFalse();
    }

    [Theory]
    [InlineData(950, 1, 1, true)]
    [InlineData(0, 1, 1, true)]
    [InlineData(951, 1, 1, false)]
    [InlineData(-1, 1, 1, false)]
    [InlineData(900, 0, 1, false)]
    [InlineData(900, 1, 0, false)]
    public void TheCeilingNeverReachesTheFreeAllowance(int gigabytes, int perDay, int concurrent, bool valid) =>
        DevicesModuleOptions.IsValid(new() { RemoteIce = new() { MonthlyGigabytes = gigabytes, PerAccountPerDay = perDay, Concurrent = concurrent } })
            .Should().Be(valid);

    [Fact]
    public void TheProofOfTheApproval_EndsWithTheConnectionOfThatPc_AndHasNoRoomBeyondTheCap()
    {
        var states = new PcDeviceStates(new FakeTimeProvider(T0));
        states.Answered("pc", "dev", accepted: true);
        states.Answered("other", "dev", accepted: true);
        states.IsAccepted("pc", "another").Should().BeFalse();

        states.OnPresenceChanged(new AgentPresenceInfo("pc", false, null, "1.0", [], null));
        states.IsAccepted("pc", "dev").Should().BeFalse();
        states.IsAccepted("other", "dev").Should().BeTrue();

        for (var i = 0; i < 256; i++)
        {
            states.Answered("pc", $"d{i}", accepted: true);
        }

        states.IsAccepted("pc", "d254").Should().BeTrue();
        states.IsAccepted("pc", "d255").Should().BeFalse();
    }

    [Fact]
    public void ADeviceAcceptedAgainWithNoRoom_StaysAccepted_AndOneMoreStaysOut()
    {
        var states = new PcDeviceStates(new FakeTimeProvider(T0));
        for (var i = 0; i < 256; i++)
        {
            states.Answered("pc", $"d{i}", accepted: true);
        }

        states.Answered("pc", "d0", accepted: true);
        states.Answered("pc", "one-more", accepted: true);

        states.IsAccepted("pc", "d0").Should().BeTrue();
        states.IsAccepted("pc", "one-more").Should().BeFalse();

        states.Answered("pc", "d0", accepted: false);
        states.IsAccepted("pc", "d0").Should().BeFalse();
    }

    [Fact]
    public void WhatIsReservedForAKey_CoversTheWholeLifeAtTheFullSpeedOfTheRelay()
    {
        var most = 100_000_000d / 8 * RemoteIceOptions.MaxValidity.TotalSeconds / 1_000_000_000d;
        most.Should().BeLessThanOrEqualTo(RemoteIceOptions.ReservedGigabytes);
        (new RemoteIceOptions().Enabled, new RemoteIceOptions().AcceptEstimatedCeiling).Should().Be((false, false));
    }
}
