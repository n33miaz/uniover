using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcTargetCacheTests
{
    private static readonly Guid Alice = Guid.Parse("22222222-2222-7222-8222-222222222222");

    private static PcAgentRow Row(string slug) => new(Guid.CreateVersion7(), slug, Alice, DateTimeOffset.UnixEpoch);

    [Fact]
    public void KeepsTheRowsOnlyForAFewSeconds()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var cache = new PcTargetCache(time);
        cache.Set(Alice, [Row("pc-alice")]);

        time.Advance(PcTargetCache.Lifetime - TimeSpan.FromMilliseconds(1));
        cache.TryGet(Alice, out var rows).Should().BeTrue();
        rows.Should().ContainSingle().Which.Slug.Should().Be("pc-alice");

        time.Advance(TimeSpan.FromMilliseconds(1));
        cache.TryGet(Alice, out _).Should().BeFalse();
    }

    [Fact]
    public void NeverKeepsAnEmptyList_SoANewlyPairedPcShowsUpAtOnce()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(DateTimeOffset.UnixEpoch));
        cache.Set(Alice, []);
        cache.TryGet(Alice, out _).Should().BeFalse();
    }

    [Fact]
    public async Task ARevokedAgentMakesTheNextRequestReadTheDatabase()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(DateTimeOffset.UnixEpoch));
        cache.Set(Alice, [Row("pc-alice")]);

        await new PcAgentRevokedInvalidator(cache).HandleAsync(
            new UniOver.Modules.Devices.Contracts.Pairing.AgentRevoked(Guid.CreateVersion7(), DateTimeOffset.UtcNow, Guid.CreateVersion7(), "pc-alice"),
            TestContext.Current.CancellationToken);

        cache.TryGet(Alice, out _).Should().BeFalse();
    }
}
