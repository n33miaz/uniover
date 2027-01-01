using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Audit;
using UniOver.Modules.Identity.Persistence;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Identity.Tests.Audit;

public sealed class AuditReaderThingsTests : IDisposable
{
    private static readonly Guid Tv = Guid.NewGuid();

    private readonly IdentityDbContext _db = new(
        new DbContextOptionsBuilder<IdentityDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options);

    private sealed class Source(string module) : IAuditSource
    {
        public List<AuditQuery> Asked { get; } = [];

        public AuditSourceInfo Info { get; } = new(module, 30, []);

        public Task<IReadOnlyList<AuditRecord>> ReadAsync(AuditQuery query, CancellationToken cancellationToken)
        {
            Asked.Add(query);
            return Task.FromResult<IReadOnlyList<AuditRecord>>([]);
        }
    }

    public void Dispose() => _db.Dispose();

    private async Task<Source[]> ReadAsync(IReadOnlyDictionary<string, IReadOnlyCollection<Guid>>? things)
    {
        Source[] sources = [new("tv"), new("devices"), new("identity")];
        await new AuditReader(sources, _db).ReadPageAsync(
            new AuditFilter(null, null, Guid.NewGuid(), [], [], null, things), 50, null, hideOrigin: true, TestContext.Current.CancellationToken);
        return sources;
    }

    [Fact]
    public async Task WithThings_OnlyTheSourcesThatHaveThemAreRead_EachWithItsOwn()
    {
        var sources = await ReadAsync(new Dictionary<string, IReadOnlyCollection<Guid>> { ["tv"] = [Tv] });

        sources[0].Asked.Should().ContainSingle().Which.Things.Should().Equal(Tv);
        sources.Skip(1).SelectMany(s => s.Asked).Should().BeEmpty("a source that does not know the things would answer with everything");
    }

    [Fact]
    public async Task WithoutThings_EverySourceIsReadWhole()
    {
        var sources = await ReadAsync(things: null);

        sources.Select(s => s.Asked.Should().ContainSingle().Which.Things).Should().OnlyContain(t => t == null);
    }
}
