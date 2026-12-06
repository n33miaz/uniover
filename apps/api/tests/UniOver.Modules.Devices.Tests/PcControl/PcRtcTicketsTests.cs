using System.Security.Cryptography;
using System.Text;
using AwesomeAssertions;
using Microsoft.IdentityModel.Tokens;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>
/// Casos de borda do bilhete assinado do canal direto: validade, entradas inválidas, cargas assinadas mas fora do contrato e leitura repetida
/// ou concorrente. O bilhete não tem estado: ler não o consome, então "uso único" é decidido por quem registra a sessão, não por ele.
/// </summary>
public sealed class PcRtcTicketsTests
{
    private static readonly Guid Alice = Guid.Parse("22222222-2222-7222-8222-222222222222");
    private static readonly Guid Family = Guid.Parse("44444444-4444-7444-8444-444444444444");
    private static readonly Guid Tv = Guid.Parse("55555555-5555-7555-8555-555555555555");
    private static readonly DateTimeOffset Start = DateTimeOffset.Parse("2026-11-11T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture);

    private static string KeyOf(byte seed) => Convert.ToBase64String(Enumerable.Range(0, 32).Select(i => (byte)(seed + i)).ToArray());

    private static PcRtcTickets Tickets(string? signing = null, string? previous = null) =>
        new(JwtKeySet.Create(
            new JwtKeyOptions { SigningKey = signing ?? KeyOf(1), PreviousSigningKey = previous },
            Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance));

    private static PcRtcTicketClaims Claims(
        PcRtcScopes scopes = PcRtcScopes.Pc,
        TimeSpan? lifetime = null,
        Guid? family = null,
        string? device = "3fa9c10d7be2465a",
        Guid? tv = null) =>
        new(Guid.CreateVersion7(), Alice, family, device, scopes, tv, "pc-casa", Start, Start + (lifetime ?? TimeSpan.FromMinutes(15)));

    /// <summary>Assina uma carga qualquer com a mesma chave derivada do emissor, para provar que só a assinatura não basta.</summary>
    private static string Forge(string json, string? signing = null)
    {
        var derived = HKDF.DeriveKey(
            HashAlgorithmName.SHA256,
            Convert.FromBase64String(signing ?? KeyOf(1)),
            32,
            salt: null,
            info: Encoding.UTF8.GetBytes("uniover/pc-rtc-ticket/v1"));
        var payload = Encoding.UTF8.GetBytes(json);
        return Base64UrlEncoder.Encode(payload) + "." + Base64UrlEncoder.Encode(HMACSHA256.HashData(derived, payload));
    }

    private static string Body(string version = "1", string scopes = "1", string exp = "4102444800", string iat = "1700000000", string slug = "\"pc-casa\"", string sid = "\"11111111-1111-7111-8111-111111111111\"") =>
        $"{{\"v\":{version},\"sid\":{sid},\"uid\":\"{Alice}\",\"fam\":null,\"dev\":null,\"sc\":{scopes},\"tv\":null,\"ag\":{slug},\"iat\":{iat},\"exp\":{exp}}}";

    // ---- construção e emissão ----

    [Fact]
    public void TheConstructorAndIssueRefuseNull()
    {
        var construct = () => new PcRtcTickets(null!);
        var issue = () => Tickets().Issue(null!);

        construct.Should().Throw<ArgumentNullException>();
        issue.Should().Throw<ArgumentNullException>();
    }

    [Fact]
    public void TheSameClaimsIssueTheSameTicket_AndTheTicketIsTwoUrlSafeParts()
    {
        var claims = Claims();

        var first = Tickets().Issue(claims);

        first.Should().Be(Tickets().Issue(claims));
        first.Split('.').Should().HaveCount(2);
        first.Should().MatchRegex("^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$");
        first.Length.Should().BeLessThan(1024);
    }

    [Fact]
    public void OptionalClaimsSurviveAsNull()
    {
        var claims = Claims(family: null, device: null, tv: null);

        var read = Tickets().Read(Tickets().Issue(claims), Start);

        read.Should().NotBeNull();
        read!.Family.Should().BeNull();
        read.DeviceId.Should().BeNull();
        read.TvId.Should().BeNull();
    }

    [Fact]
    public void SecondsPrecisionIsKept_AndTheSubsecondPartIsDropped()
    {
        var claims = Claims() with { IssuedAt = Start.AddMilliseconds(900), ExpiresAt = Start.AddMinutes(1).AddMilliseconds(900) };

        var read = Tickets().Read(Tickets().Issue(claims), Start);

        read!.IssuedAt.Should().Be(Start);
        read.ExpiresAt.Should().Be(Start.AddMinutes(1));
    }

    // ---- expiração ----

    [Fact]
    public void TheTicketIsValidUntilTheLastSecond_AndRefusedAtTheExactExpiry()
    {
        var tickets = Tickets();
        var ticket = tickets.Issue(Claims(lifetime: TimeSpan.FromMinutes(1)));

        tickets.Read(ticket, Start.AddSeconds(59)).Should().NotBeNull();
        tickets.Read(ticket, Start.AddSeconds(59).AddTicks(9_999_999)).Should().NotBeNull();
        tickets.Read(ticket, Start.AddMinutes(1)).Should().BeNull();
        tickets.Read(ticket, Start.AddMinutes(1).AddTicks(1)).Should().BeNull();
    }

    [Fact]
    public void AnExpiredTicketStaysExpired_EvenWhenTheClockGoesBackAndForth()
    {
        var tickets = Tickets();
        var ticket = tickets.Issue(Claims(lifetime: TimeSpan.FromSeconds(30)));

        tickets.Read(ticket, Start.AddMinutes(5)).Should().BeNull();
        tickets.Read(ticket, Start).Should().NotBeNull();
        tickets.Read(ticket, Start.AddMinutes(5)).Should().BeNull();
    }

    [Fact]
    public void ATicketThatAlreadyExpiredWhenIssued_IsNeverAccepted()
    {
        var tickets = Tickets();

        tickets.Read(tickets.Issue(Claims(lifetime: TimeSpan.Zero)), Start).Should().BeNull();
        tickets.Read(tickets.Issue(Claims(lifetime: TimeSpan.FromHours(-1))), Start).Should().BeNull();
    }

    [Fact]
    public void ANowInAnyOffset_IsComparedAsTheSameInstant()
    {
        var tickets = Tickets();
        var ticket = tickets.Issue(Claims(lifetime: TimeSpan.FromMinutes(1)));

        tickets.Read(ticket, Start.AddSeconds(59).ToOffset(TimeSpan.FromHours(-3))).Should().NotBeNull();
        tickets.Read(ticket, Start.AddMinutes(1).ToOffset(TimeSpan.FromHours(9))).Should().BeNull();
    }

    // ---- entradas inválidas ----

    [Theory]
    [InlineData(" ")]
    [InlineData("..")]
    [InlineData("a.b.c")]
    [InlineData("e30.")]
    [InlineData("e30.e30")]
    [InlineData("%%%.%%%")]
    [InlineData("a.b")]
    public void MalformedTicketsAreRefusedWithoutThrowing(string ticket)
    {
        var read = () => Tickets().Read(ticket, Start);

        read.Should().NotThrow();
        read().Should().BeNull();
    }

    [Fact]
    public void ALengthAboveTheLimitIsRefusedBeforeAnyDecoding_AndAtTheLimitItIsDecoded()
    {
        var tickets = Tickets();
        var valid = tickets.Issue(Claims());

        tickets.Read(new string('a', 1025) + "." + "b", Start).Should().BeNull();
        tickets.Read(valid + new string('A', 1025 - valid.Length), Start).Should().BeNull();
        tickets.Read(valid, Start).Should().NotBeNull();
        tickets.Read(new string('a', 1020) + "." + "b", Start).Should().BeNull();
    }

    [Fact]
    public void AnExtraSegmentIsRefused_AndSurroundingWhitespaceChangesNothingAboutTheClaims()
    {
        var tickets = Tickets();
        var claims = Claims();
        var ticket = tickets.Issue(claims);

        tickets.Read(ticket + ".x", Start).Should().BeNull();
        // O decodificador ignora espaços; a assinatura cobre os bytes da carga, então o que se lê é sempre o que a API emitiu.
        tickets.Read(" " + ticket + " ", Start).Should().Be(claims);
    }

    [Fact]
    public void ASwappedOrTruncatedSignatureIsRefused()
    {
        var tickets = Tickets();
        var one = tickets.Issue(Claims()).Split('.');
        var two = tickets.Issue(Claims() with { AgentSlug = "outro-pc" }).Split('.');

        tickets.Read(one[0] + "." + two[1], Start).Should().BeNull();
        tickets.Read(one[0] + "." + one[1][..^4], Start).Should().BeNull();
        tickets.Read(one[0] + "." + one[1] + "AAAA", Start).Should().BeNull();
    }

    [Fact]
    public void ATicketSignedByAKeyDerivedForAnotherPurpose_IsRefused()
    {
        // O mesmo segredo, sem a derivação própria do bilhete, não vale: a chave do JWT não assina bilhete.
        var payload = Encoding.UTF8.GetBytes(Body());
        var raw = HMACSHA256.HashData(Convert.FromBase64String(KeyOf(1)), payload);
        var ticket = Base64UrlEncoder.Encode(payload) + "." + Base64UrlEncoder.Encode(raw);

        Tickets().Read(ticket, Start).Should().BeNull();
    }

    // ---- cargas assinadas, mas fora do contrato ----

    [Fact]
    public void AWellFormedSignedPayload_IsAcceptedByTheForgeHelper()
    {
        // Controle: sem ele, as recusas abaixo poderiam vir de um forjador quebrado.
        var read = Tickets().Read(Forge(Body()), Start);

        read.Should().NotBeNull();
        read!.AgentSlug.Should().Be("pc-casa");
        read.Scopes.Should().Be(PcRtcScopes.Pc);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("2")]
    [InlineData("4")]
    [InlineData("8")]
    [InlineData("-1")]
    public void ScopesOutsideThePcAndTvCombinations_AreRefusedEvenWhenSigned(string scopes)
    {
        var read = Tickets().Read(Forge(Body(scopes: scopes)), Start);

        if (scopes == "2")
        {
            // Só TV é um valor válido (1..3): o piso é "algum escopo", não "o escopo do PC".
            read.Should().NotBeNull();
        }
        else
        {
            read.Should().BeNull();
        }
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    public void EveryValidScopeCombinationRoundTrips(int scopes) =>
        Tickets().Read(Forge(Body(scopes: scopes.ToString(System.Globalization.CultureInfo.InvariantCulture))), Start)!.Scopes.Should().Be((PcRtcScopes)scopes);

    [Theory]
    [InlineData("0")]
    [InlineData("2")]
    [InlineData("-1")]
    public void AnotherFormatVersion_IsRefusedEvenWhenSigned(string version) =>
        Tickets().Read(Forge(Body(version: version)), Start).Should().BeNull();

    [Fact]
    public void ASignedPayloadWithoutTheAgentSlug_IsRefused()
    {
        Tickets().Read(Forge(Body(slug: "null")), Start).Should().BeNull();
        Tickets().Read(Forge("{\"v\":1,\"sc\":1,\"exp\":4102444800}"), Start).Should().BeNull();
    }

    [Theory]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("1")]
    [InlineData("\"texto\"")]
    [InlineData("{")]
    [InlineData("")]
    public void ASignedPayloadThatIsNotAnObjectOfTheContract_IsRefused(string json) =>
        Tickets().Read(Forge(json), Start).Should().BeNull();

    [Theory]
    [InlineData("\"nao-e-guid\"")]
    [InlineData("42")]
    public void ASignedPayloadWithABadSessionId_IsRefused(string sid) =>
        Tickets().Read(Forge(Body(sid: sid)), Start).Should().BeNull();

    [Theory]
    [InlineData("99999999999999999")]
    [InlineData("-99999999999999999")]
    [InlineData("9223372036854775807")]
    [InlineData("99999999999999999999999")]
    [InlineData("1.5")]
    [InlineData("\"4102444800\"")]
    public void AnImpossibleInstantInASignedPayload_IsRefusedWithoutThrowing(string exp)
    {
        var read = () => Tickets().Read(Forge(Body(exp: exp)), Start);

        read.Should().NotThrow();
        read().Should().BeNull();
    }

    [Fact]
    public void AnImpossibleIssuedAtInASignedPayload_IsRefusedWithoutThrowing()
    {
        var read = () => Tickets().Read(Forge(Body(iat: "99999999999999999")), Start);

        read.Should().NotThrow();
        read().Should().BeNull();
    }

    // ---- reuso e concorrência ----

    [Fact]
    public void ReadingDoesNotConsumeTheTicket_SoOnlyTheSessionRegistryMakesItSingleUse()
    {
        var tickets = Tickets();
        var ticket = tickets.Issue(Claims(PcRtcScopes.Pc | PcRtcScopes.Tv, tv: Tv, family: Family));

        var reads = Enumerable.Range(0, 5).Select(_ => tickets.Read(ticket, Start.AddMinutes(1))).ToList();

        reads.Should().AllSatisfy(read => read.Should().NotBeNull());
        reads.Distinct().Should().ContainSingle();
    }

    [Fact]
    public void TheTicketOfOneInstanceIsAcceptedByAnotherWithTheSameKey_AsAfterARestart()
    {
        var ticket = Tickets().Issue(Claims());

        Tickets().Read(ticket, Start).Should().NotBeNull();
        Tickets(KeyOf(2)).Read(ticket, Start).Should().BeNull();
    }

    [Fact]
    public void RotatingTheKey_KeepsTheOldTicketsValid_ButOnlyForTheNewestPair()
    {
        var old = Tickets(KeyOf(1)).Issue(Claims());
        var current = Tickets(KeyOf(2), previous: KeyOf(1)).Issue(Claims());
        var afterSecondRotation = Tickets(KeyOf(3), previous: KeyOf(2));

        Tickets(KeyOf(2), previous: KeyOf(1)).Read(old, Start).Should().NotBeNull();
        afterSecondRotation.Read(current, Start).Should().NotBeNull();
        afterSecondRotation.Read(old, Start).Should().BeNull();
        Tickets(KeyOf(1), previous: KeyOf(2)).Read(current, Start).Should().NotBeNull();
    }

    [Fact]
    public async Task ManyParallelReadsOfTheSameTicket_AllSeeTheSameClaims()
    {
        var tickets = Tickets();
        var claims = Claims(PcRtcScopes.Pc | PcRtcScopes.Tv, tv: Tv, family: Family);
        var ticket = tickets.Issue(claims);

        var reads = await Task.WhenAll(Enumerable.Range(0, 64).Select(_ => Task.Run(() => tickets.Read(ticket, Start.AddMinutes(1)))));

        reads.Should().AllSatisfy(read => read.Should().Be(claims));
    }

    [Fact]
    public async Task ParallelIssueAndRead_NeverMixTheClaimsOfDifferentTickets()
    {
        var tickets = Tickets();
        var all = Enumerable.Range(0, 64)
            .Select(i => Claims(i % 2 == 0 ? PcRtcScopes.Pc : PcRtcScopes.Tv, lifetime: TimeSpan.FromMinutes(1 + i)) with { AgentSlug = $"pc-{i}" })
            .ToList();

        var outcome = await Task.WhenAll(all.Select(claims => Task.Run(() => (claims, read: tickets.Read(tickets.Issue(claims), Start)))));

        outcome.Should().AllSatisfy(pair => pair.read.Should().Be(pair.claims));
    }

    [Fact]
    public async Task ParallelReadsAcrossTheExpiry_EachOneDecidesByItsOwnClock()
    {
        var tickets = Tickets();
        var ticket = tickets.Issue(Claims(lifetime: TimeSpan.FromMinutes(1)));

        var reads = await Task.WhenAll(Enumerable.Range(0, 64).Select(i => Task.Run(() => (late: i % 2 == 1, read: tickets.Read(ticket, Start.AddSeconds(i % 2 == 1 ? 60 : 30))))));

        reads.Where(r => r.late).Should().AllSatisfy(r => r.read.Should().BeNull());
        reads.Where(r => !r.late).Should().AllSatisfy(r => r.read.Should().NotBeNull());
    }
}
