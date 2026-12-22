using System.Security.Cryptography;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.Modules.Devices.Tests.UnlockApproval;

/// <summary>O código de confiança contra os vetores que a janela do instalador também confere, e as chaves que entram nele.</summary>
public class UnlockTrustTests
{
    private const string Device = "pc-casa";

    private static string NewSeed() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private static string PublicOf(string seed)
    {
        using var key = UnlockSigningKey.Parse(seed)!;
        return key.PublicKey;
    }

    private static string[] Published(string current, string previous = "", bool enabled = true)
    {
        using var keys = new UnlockSigningKeys(
            Options.Create(new DevicesModuleOptions
            {
                UnlockApproval = new UnlockApprovalOptions { Enabled = enabled, SigningKey = current, PreviousSigningKey = previous },
            }),
            NullLogger<UnlockSigningKeys>.Instance);
        return [.. keys.PublicKeys];
    }

    [Fact]
    public void SharedVectors_GiveTheSameCode_InAnyKeyOrder()
    {
        var folder = new DirectoryInfo(AppContext.BaseDirectory);
        while (folder is not null && !Directory.Exists(Path.Combine(folder.FullName, "contracts", "agent")))
        {
            folder = folder.Parent;
        }

        using var document = JsonDocument.Parse(File.ReadAllText(
            Path.Combine(folder!.FullName, "contracts", "agent", "secure-desktop", "vectors", "unlock-trust.v1.json")));
        var vectors = document.RootElement.GetProperty("vectors").EnumerateArray().ToArray();

        vectors.Should().HaveCountGreaterThanOrEqualTo(3);
        foreach (var vector in vectors)
        {
            var device = vector.GetProperty("device").GetString()!;
            string[] keys = [.. vector.GetProperty("keys").EnumerateArray().Select(k => k.GetString()!)];
            var expected = vector.GetProperty("code").GetString();

            UnlockTrust.Code(device, keys).Should().Be(expected);
            UnlockTrust.Code(device, keys.Reverse()).Should().Be(expected);
            UnlockTrust.Code(device, [.. keys, keys[0]]).Should().Be(expected, "uma chave repetida conta uma vez");
        }
    }

    [Fact]
    public void AnyChangedValue_ChangesTheCode()
    {
        var (first, second) = (PublicOf(NewSeed()), PublicOf(NewSeed()));

        string[] codes =
        [
            UnlockTrust.Code(Device, [first]),
            UnlockTrust.Code(Device, [second]),
            UnlockTrust.Code(Device, [first, second]),
            UnlockTrust.Code("pc-casa-2", [first]),
        ];

        codes.Should().OnlyHaveUniqueItems();
        codes.Should().AllSatisfy(c => c.Should().MatchRegex("^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$"));
    }

    [Fact]
    public void ValuesOutsideTheFormat_NeverGetACode()
    {
        var key = PublicOf(NewSeed());

        // Com o separador dentro do identificador, dois conjuntos diferentes dariam o mesmo código.
        FluentActions.Invoking(() => UnlockTrust.Code($"{Device}\n{key}", [key])).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => UnlockTrust.Code("", [key])).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => UnlockTrust.Code(Device, [])).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => UnlockTrust.Code(Device, [key, "AAAA"])).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => UnlockTrust.Code(Device, [key + "\n"])).Should().Throw<ArgumentException>("só a escrita canônica vale");
    }

    [Fact]
    public void PublishedKeys_AreTheCurrentAndThePrevious_InTheOrderOfTheCode()
    {
        var (current, previous) = (NewSeed(), NewSeed());
        string[] both = [PublicOf(current), PublicOf(previous)];

        Published(current).Should().Equal(PublicOf(current));
        Published(current, previous).Should().Equal(both.Order(StringComparer.Ordinal));
        Published(previous, current).Should().Equal(Published(current, previous), "trocar os papéis não muda o que o PC fixa");
        Published(current, current).Should().Equal([PublicOf(current)], "a mesma chave nos dois campos é uma só");
    }

    [Fact]
    public void AnInvalidPreviousKey_IsNotPublished_AndAnInvalidCurrentKeyPublishesNothing()
    {
        var seed = NewSeed();

        Published(seed, "chave-fora-do-formato").Should().Equal(PublicOf(seed));
        Published("chave-fora-do-formato", seed).Should().BeEmpty();
        Published(seed, enabled: false).Should().BeEmpty();
    }
}
