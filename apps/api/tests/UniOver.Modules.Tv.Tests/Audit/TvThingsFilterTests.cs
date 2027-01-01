using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Audit;
using UniOver.Modules.Tv.Persistence;
using UniOver.SharedKernel.Audit;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Tv.Tests.Audit;

/// <summary>An empty list of TVs is answered without the database: the context here has none, so a query throws.</summary>
public sealed class TvThingsFilterTests : IDisposable
{
    private static readonly DateTimeOffset At = new(2026, 12, 16, 18, 0, 0, TimeSpan.Zero);

    private readonly TvDbContext _db = new(new DbContextOptionsBuilder<TvDbContext>().Options);

    private sealed class Lifetime : IAccessLifetime
    {
        public TimeSpan Longest => TimeSpan.FromMinutes(10);
    }

    public void Dispose() => _db.Dispose();

    [Fact]
    public async Task TheTimeOfUse_OfNoTv_MakesNoQuery()
    {
        var source = new TvUsageTimeSource(_db, new Lifetime(), Options.Create(new TvModuleOptions()));

        (await source.ReadAsync(Guid.NewGuid(), At, At.AddDays(1), things: [], TestContext.Current.CancellationToken)).Should().BeEmpty();
        var all = () => source.ReadAsync(Guid.NewGuid(), At, At.AddDays(1), things: null, TestContext.Current.CancellationToken);
        await all.Should().ThrowAsync<InvalidOperationException>("without a list everything is read");
    }

    [Fact]
    public async Task TheTrail_OfNoTv_MakesNoQuery()
    {
        var source = new TvAuditSource(_db);

        (await source.ReadAsync(new AuditQuery(10, Things: []), TestContext.Current.CancellationToken)).Should().BeEmpty();
        var all = () => source.ReadAsync(new AuditQuery(10), TestContext.Current.CancellationToken);
        await all.Should().ThrowAsync<InvalidOperationException>("without a list everything is read");
    }
}
