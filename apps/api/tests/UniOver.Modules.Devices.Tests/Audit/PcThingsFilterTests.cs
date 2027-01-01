using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Audit;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Devices.Persistence;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Devices.Tests.Audit;

/// <summary>An empty list of PCs is answered without the database: the context here has none, so a query throws.</summary>
public sealed class PcThingsFilterTests : IDisposable
{
    private static readonly DateTimeOffset At = new(2026, 12, 16, 18, 0, 0, TimeSpan.Zero);

    private readonly DevicesDbContext _db = new(new DbContextOptionsBuilder<DevicesDbContext>().Options);

    public void Dispose() => _db.Dispose();

    [Fact]
    public async Task TheTimeOfUse_OfNoPc_MakesNoQuery_AndLeavesOutWhatIsInMemory()
    {
        var person = Guid.NewGuid();
        var ledger = new PcUsageLedger(new FakeTimeProvider(At), Options.Create(new DevicesModuleOptions()));
        ledger.Command(person, Guid.NewGuid());
        var source = new PcUsageTimeSource(_db, ledger);

        (await source.ReadAsync(person, At.AddDays(-1), At.AddDays(1), things: [], TestContext.Current.CancellationToken)).Should().BeEmpty();
        var all = () => source.ReadAsync(person, At.AddDays(-1), At.AddDays(1), things: null, TestContext.Current.CancellationToken);
        await all.Should().ThrowAsync<InvalidOperationException>("without a list everything is read");
    }

    [Fact]
    public async Task TheTrail_OfNoPc_MakesNoQuery()
    {
        var source = new DevicesAuditSource(_db);

        (await source.ReadAsync(new AuditQuery(10, Things: []), TestContext.Current.CancellationToken)).Should().BeEmpty();
        var all = () => source.ReadAsync(new AuditQuery(10), TestContext.Current.CancellationToken);
        await all.Should().ThrowAsync<InvalidOperationException>("without a list everything is read");
    }
}
