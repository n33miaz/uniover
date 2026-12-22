using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using NSec.Cryptography;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.Modules.Devices.Tests.UnlockApproval;

/// <summary>A prova de desbloqueio contra os vetores que o agente também confere, e as chaves que a assinam.</summary>
public class UnlockProofTests
{
    private static JsonElement[] Vectors()
    {
        var folder = new DirectoryInfo(AppContext.BaseDirectory);
        while (folder is not null && !Directory.Exists(Path.Combine(folder.FullName, "contracts", "agent")))
        {
            folder = folder.Parent;
        }

        var file = Path.Combine(folder!.FullName, "contracts", "agent", "secure-desktop", "vectors", "unlock-proof.v1.json");
        using var document = JsonDocument.Parse(File.ReadAllText(file));
        return [.. document.RootElement.GetProperty("vectors").EnumerateArray().Select(v => v.Clone())];
    }

    private static byte[] Hex(JsonElement vector, string name) => Convert.FromHexString(vector.GetProperty(name).GetString()!);

    private static string NewSeed() => Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));

    private static UnlockSigningKeys Keys(string current, string previous = "", bool enabled = true) => new(
        Options.Create(new DevicesModuleOptions
        {
            UnlockApproval = new UnlockApprovalOptions { Enabled = enabled, SigningKey = current, PreviousSigningKey = previous },
        }),
        NullLogger<UnlockSigningKeys>.Instance);

    [Fact]
    public void SharedVectors_MatchByteForByte()
    {
        var vectors = Vectors();
        vectors.Should().HaveCountGreaterThanOrEqualTo(2);
        foreach (var vector in vectors)
        {
            var code = Hex(vector, "code");
            var seconds = vector.GetProperty("seconds").GetInt32();
            var proof = Hex(vector, "proof");
            var signature = proof[^UnlockProof.SignatureBytes..];

            var message = UnlockProof.Message(vector.GetProperty("device").GetString()!, vector.GetProperty("session").GetUInt32(), code, seconds);

            message.Should().Equal(Hex(vector, "message"));
            UnlockProof.Encode(code, seconds, signature).Should().Equal(proof);
            UnlockSigningKey.IdOf(Hex(vector, "publicKey")).Should().Be(vector.GetProperty("keyId").GetString());
            var publicKey = PublicKey.Import(SignatureAlgorithm.Ed25519, Hex(vector, "publicKey"), KeyBlobFormat.RawPublicKey);
            SignatureAlgorithm.Ed25519.Verify(publicKey, message, signature).Should().BeTrue();
        }
    }

    [Fact]
    public void Prove_SignsTheMessageOfThatPcSessionCodeAndWindow()
    {
        var seed = NewSeed();
        using var key = UnlockSigningKey.Parse(seed)!;
        using var same = Key.Import(SignatureAlgorithm.Ed25519, Convert.FromBase64String(seed), KeyBlobFormat.RawPrivateKey);
        var code = Enumerable.Range(0, 32).Select(i => (byte)i).ToArray();

        var proof = key.Prove("pc-casa", 3, code, 90);

        proof.Should().HaveCount(99);
        var signature = proof[35..];
        SignatureAlgorithm.Ed25519.Verify(same.PublicKey, UnlockProof.Message("pc-casa", 3, code, 90), signature).Should().BeTrue();
        SignatureAlgorithm.Ed25519.Verify(same.PublicKey, UnlockProof.Message("pc-outro", 3, code, 90), signature).Should().BeFalse();
        SignatureAlgorithm.Ed25519.Verify(same.PublicKey, UnlockProof.Message("pc-casa", 4, code, 90), signature).Should().BeFalse();
        SignatureAlgorithm.Ed25519.Verify(same.PublicKey, UnlockProof.Message("pc-casa", 3, code, 91), signature).Should().BeFalse();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(121)]
    public void AWindowOutsideTheLimit_IsNeverSigned(int seconds)
    {
        using var key = UnlockSigningKey.Parse(NewSeed())!;

        var prove = () => key.Prove("pc-casa", 1, new byte[32], seconds);

        prove.Should().Throw<ArgumentOutOfRangeException>();
        DevicesModuleOptions.IsValid(new DevicesModuleOptions { UnlockApproval = new UnlockApprovalOptions { ProofSeconds = seconds } })
            .Should().BeFalse("a API não sobe com uma janela que o PC recusaria");
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("não é base64")]
    [InlineData("AAAA")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public void WithoutAValidCurrentKey_TheApprovalIsNotAvailable(string current)
    {
        using var keys = Keys(current, NewSeed());

        keys.Available.Should().BeFalse("a chave anterior sozinha não liga a aprovação");
    }

    [Fact]
    public void TurnedOff_TheApprovalIsNotAvailable()
    {
        using var keys = Keys(NewSeed(), enabled: false);

        keys.Available.Should().BeFalse();
        new UnlockApprovalOptions().Enabled.Should().BeFalse("vem desligada");
    }

    [Fact]
    public void For_PrefersTheCurrentKey_FallsBackToThePrevious_AndRefusesUnknownOnes()
    {
        var (current, previous) = (NewSeed(), NewSeed());
        using var keys = Keys(current, previous);
        using var currentKey = UnlockSigningKey.Parse(current)!;
        using var previousKey = UnlockSigningKey.Parse(previous)!;

        keys.For([previousKey.KeyId, currentKey.KeyId])!.KeyId.Should().Be(currentKey.KeyId);
        keys.For([previousKey.KeyId])!.KeyId.Should().Be(previousKey.KeyId);
        keys.For(["0123456789abcdef"]).Should().BeNull();
        keys.For([]).Should().BeNull();
    }

    [Fact]
    public void Codes_AreCheckedAgainBeforeSigning()
    {
        static UnlockCodes Of(params byte[][] codes) => new(1, ["0123456789abcdef"], codes);
        static byte[] Code(byte value) => [.. Enumerable.Repeat(value, 32)];

        Of(Code(1)).IsValid.Should().BeTrue();
        Of(Code(1), Code(2), Code(3), Code(4)).IsValid.Should().BeTrue();
        Of().IsValid.Should().BeFalse("sem código não há o que assinar");
        Of(Code(1), Code(2), Code(3), Code(4), Code(5)).IsValid.Should().BeFalse("no máximo quatro");
        Of(Code(1), Code(1)).IsValid.Should().BeFalse("repetido");
        Of(new byte[31]).IsValid.Should().BeFalse("curto");
        Of(new byte[33]).IsValid.Should().BeFalse("longo");
    }

    [Fact]
    public void Exchanges_OnlyTheRightAgentAndRequestAreHeard_OneAtATime()
    {
        var exchanges = new UnlockExchanges(TimeProvider.System);
        var codes = new UnlockCodes(1, ["0123456789abcdef"], [new byte[32]]);
        var exchange = exchanges.TryBegin("pc-casa")!;

        exchanges.TryBegin("pc-casa").Should().BeNull("uma aprovação por vez");
        exchanges.CompleteCodes("pc-outro", exchange.RequestId, codes).Should().BeFalse();
        exchanges.CompleteCodes("pc-casa", Guid.NewGuid(), codes).Should().BeFalse();
        exchanges.CompleteCodes("pc-casa", exchange.RequestId, codes).Should().BeTrue();
        exchanges.CompleteCodes("pc-casa", exchange.RequestId, codes).Should().BeFalse("a primeira resposta é a que vale");

        exchange.Dispose();
        exchanges.CompleteResult("pc-casa", exchange.RequestId, [true]).Should().BeFalse();
        using var next = exchanges.TryBegin("pc-casa");
        next.Should().NotBeNull();
    }
}
