using System.Net;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Tests.Transport;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>
/// Sem PC nomeado, o controle abre no PC da rede de quem pede. A rede só ordena os PCs conectados da própria pessoa: nunca dá acesso, não passa
/// na frente do PC nomeado nem tira o canal aberto do PC em que ele está.
/// </summary>
public sealed class PcOwnNetworkTests
{
    private const string Home = "198.51.100.7";
    private const string Away = "203.0.113.9";

    private static readonly Guid Person = Guid.Parse("22222222-2222-7222-8222-222222222222");
    private static readonly Guid Someone = Guid.Parse("33333333-3333-7333-8333-333333333333");
    private static readonly Guid Login = Guid.Parse("44444444-4444-7444-8444-444444444444");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PcCandidate Pc(string slug, int ageMinutes, bool connected = true, bool near = false, Guid? owner = null) =>
        new(Guid.CreateVersion7(), slug, owner ?? Person, RestartRig.Start.AddMinutes(-ageMinutes), connected, [PcMessages.Capability],
            OnCallerNetwork: near);

    [Theory]
    [InlineData(Home, Home)]
    [InlineData("::ffff:198.51.100.7", Home)]
    [InlineData("2001:db8:1:2::10", "2001:db8:1:2:aaaa:bbbb:cccc:dddd")]
    public async Task TheNewerPcOnTheNetworkOfTheCallerIsChosen(string caller, string pc)
    {
        var desk = new Desk(olderIp: Away, newerIp: pc) { CallerIp = caller };

        (await desk.Resolver().ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Newer);
    }

    [Theory]
    [InlineData(null, Home)]
    [InlineData(Home, null)]
    [InlineData("2001:db8:1:2::10", "2001:db8:1:3::10")]
    public async Task WithoutAnAddressOrOnAnotherNetworkTheOldestIsChosen(string? caller, string? pc)
    {
        var desk = new Desk(olderIp: null, newerIp: pc) { CallerIp = caller };

        (await desk.Resolver().ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Older);
    }

    [Fact]
    public async Task ThePcTheRequestNamesWinsOverTheNetwork()
    {
        var desk = new Desk(olderIp: Away, newerIp: Home) { CallerIp = Home };
        var resolver = desk.Resolver();
        resolver.UseOnly(desk.OlderId);

        (await resolver.ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Older);
    }

    [Fact]
    public void ADisconnectedPcOnTheNetworkDoesNotWinOverAConnectedOne() =>
        PcAgentResolver.Choose([Pc("perto-desligado", 20, connected: false, near: true), Pc("longe-ligado", 10)], Person)!
            .Slug.Should().Be("longe-ligado");

    [Fact]
    public void ThePcOfAnotherAccountOnTheSameNetworkIsNeverChosen()
    {
        var theirs = Pc("de-outra-conta", 20, near: true, owner: Someone);

        PcAgentResolver.Choose([theirs, Pc("meu", 10)], Person)!.Slug.Should().Be("meu");
        PcAgentResolver.Choose([theirs], Person).Should().BeNull();
        PcAgentResolver.Choose([theirs], Person, theirs.AgentId).Should().BeNull();
    }

    [Fact]
    public async Task OneRequestKeepsThePcItResolvedInAllItsSteps()
    {
        var desk = new Desk(olderIp: Away, newerIp: Home) { CallerIp = Home };
        var resolver = desk.Resolver();
        (await resolver.ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Newer);

        // O PC volta por outro endereço entre um passo e o outro do mesmo pedido.
        desk.Connect(Desk.Newer, Away);

        (await resolver.ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Newer);
        (await desk.Resolver().ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Older, "o pedido seguinte escolhe de novo");
    }

    [Fact]
    public async Task TheOpenChannelKeepsItsPcWhenThePhoneChangesNetwork_UntilItEnds()
    {
        var desk = new Desk(olderIp: Away, newerIp: Home) { CallerIp = Away };
        var channel = desk.Sessions.Open(Person, desk.NewerId, Desk.Newer, Login);
        desk.Sessions.FinishNegotiation(channel.Id, Person, RestartRig.Start.AddMinutes(5)).Should().BeTrue();

        (await desk.Resolver().ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Newer);
        (await desk.Resolver(login: Guid.NewGuid()).ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Older, "o canal é de outro aparelho");

        desk.Rig.Time.Advance(TimeSpan.FromMinutes(5));
        (await desk.Resolver().ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Older, "o canal já venceu");
    }

    [Fact]
    public async Task WithoutTheAddressOfTheCallerTheOpenChannelDoesNotChangeTheOrder()
    {
        var desk = new Desk(olderIp: Away, newerIp: Home);
        var channel = desk.Sessions.Open(Person, desk.NewerId, Desk.Newer, Login);
        desk.Sessions.FinishNegotiation(channel.Id, Person, RestartRig.Start.AddMinutes(5)).Should().BeTrue();

        (await desk.Resolver().ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Older);
    }

    [Fact]
    public async Task AChannelOnlyOfTheTvDoesNotHoldThePc()
    {
        var desk = new Desk(olderIp: Home, newerIp: Away) { CallerIp = Home };
        var channel = desk.Sessions.Open(Person, desk.NewerId, Desk.Newer, Login, PcRtcScopes.Tv, Guid.NewGuid());
        desk.Sessions.FinishNegotiation(channel.Id, Person, RestartRig.Start.AddMinutes(5)).Should().BeTrue();

        (await desk.Resolver().ResolveAsync(Person, Ct))!.Slug.Should().Be(Desk.Older);
    }

    /// <summary>Os dois PCs conectados da pessoa, cada um no seu endereço, e o pedido de quem está em <see cref="CallerIp"/>.</summary>
    private sealed class Desk
    {
        public const string Older = "pc-antigo";
        public const string Newer = "pc-novo";

        private readonly PcTargetCache _cache;

        public Desk(string? olderIp, string? newerIp)
        {
            _cache = new PcTargetCache(Rig.Time);
            Sessions = new PcRtcSessions(Rig.Time);
            Connect(Older, olderIp);
            Connect(Newer, newerIp);
        }

        public RestartRig Rig { get; } = new();

        public PcRtcSessions Sessions { get; }

        public Guid OlderId { get; } = Guid.CreateVersion7();

        public Guid NewerId { get; } = Guid.CreateVersion7();

        public string? CallerIp { get; init; }

        public void Connect(string slug, string? ip)
        {
            var session = new RecordingSession(slug) { RemoteIp = ip };
            Rig.Connections.Attach(session, Rig.Time.GetUtcNow());
            Rig.Connections.RecordHello(session, "1.0.0", [PcMessages.Capability], Rig.Time.GetUtcNow());
        }

        /// <summary>O resolvedor de um pedido novo.</summary>
        public PcAgentResolver Resolver(Guid? login = null)
        {
            _cache.Set(Person,
            [
                new PcAgentRow(NewerId, Newer, Person, RestartRig.Start.AddDays(-1)),
                new PcAgentRow(OlderId, Older, Person, RestartRig.Start.AddDays(-2)),
            ]);
            var http = new DefaultHttpContext();
            http.Connection.RemoteIpAddress = CallerIp is null ? null : IPAddress.Parse(CallerIp);
            return new PcAgentResolver(
                null!, Rig.Presence, _cache, Rig.Connections, new HttpContextAccessor { HttpContext = http },
                new SignedIn(login ?? Login), Sessions, Rig.Time);
        }
    }

    private sealed class SignedIn(Guid login) : ICurrentUser
    {
        public bool IsAuthenticated => true;

        public Guid? UserId => Person;

        public Guid? SessionId => login;
    }
}
