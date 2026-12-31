using System.Net;
using System.Text;
using AwesomeAssertions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteIce;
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

    private static CloudflareIceProvider Provider(HttpMessageHandler transport)
    {
        var client = new HttpClient(transport);
        CloudflareIceProvider.Configure(client);
        return new CloudflareIceProvider(client, new Monitor(new() { RemoteIce = new() { Enabled = true, KeyId = "key", ApiToken = "token" } }));
    }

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
        foreach (var transport in new[] { refused, broken, slow })
        {
            (await Provider(transport).IssueAsync(Guid.NewGuid(), TimeSpan.FromSeconds(90), Ct)).Should().BeNull();
            (await Provider(transport).RevokeAsync("u", Ct)).Should().BeFalse();
        }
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
    public void AKeyIsTakenOnlyByAChannelOfTheSameAccountLoginAndPc_AndOnlyOnce()
    {
        var time = new FakeTimeProvider(T0);
        var leases = new RemoteIceLeases(time);
        var (user, family, pc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        leases.Hold(new RemoteIceLease(Guid.NewGuid(), user, family, pc, "u", T0.AddMinutes(1)));
        var sessions = new PcRtcSessions(time, leases);

        foreach (var (u, f, p) in new[] { (Guid.NewGuid(), family, pc), (user, Guid.NewGuid(), pc), (user, family, Guid.NewGuid()) })
        {
            sessions.TakeOwned(sessions.Open(u, p, "pc", f).Id, u);
        }

        leases.Ended.TryRead(out _).Should().BeFalse();
        var (first, second) = (sessions.Open(user, pc, "pc", family), sessions.Open(user, pc, "pc", family));
        sessions.TakeOwned(second.Id, user);
        leases.Ended.TryRead(out _).Should().BeFalse("the first channel took it");
        sessions.TakeOwned(first.Id, user);
        leases.Ended.TryRead(out var ended).Should().BeTrue();
        ended!.Username.Should().Be("u");
    }

    [Fact]
    public void AnExpiredKey_IsNotCancelled()
    {
        var time = new FakeTimeProvider(T0);
        var leases = new RemoteIceLeases(time);
        var (user, family, pc) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        leases.Hold(new RemoteIceLease(Guid.NewGuid(), user, family, pc, "u", T0.AddMinutes(1)));
        var sessions = new PcRtcSessions(time, leases);
        var channel = sessions.Open(user, pc, "pc", family);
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
    public void WhatIsReservedForAKey_CoversTheWholeLifeAtTheFullSpeedOfTheRelay()
    {
        var most = 100_000_000d / 8 * RemoteIceOptions.MaxValidity.TotalSeconds / 1_000_000_000d;
        most.Should().BeLessThanOrEqualTo(RemoteIceOptions.ReservedGigabytes);
        new RemoteIceOptions().Enabled.Should().BeFalse();
    }
}
