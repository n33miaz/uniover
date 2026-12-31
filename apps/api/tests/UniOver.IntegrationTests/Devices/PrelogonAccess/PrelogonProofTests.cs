using System.Text.Json;
using AwesomeAssertions;
using NSec.Cryptography;
using UniOver.IntegrationTests.AgentProtocol;
using UniOver.Modules.Devices.Features.PrelogonAccess;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>The proof of the sign-in screen against the vector the PC also checks (required test 2, the side of the API).</summary>
public sealed class PrelogonProofTests
{
    [Fact]
    public void SharedVectors_MatchByteForByte_AndTheLockScreenProofDoesNot()
    {
        var file = Path.Combine(
            OpenApiContractTests.RepositoryRoot(), "contracts", "agent", "secure-desktop", "vectors", "prelogon-proof.v1.json");
        using var document = JsonDocument.Parse(File.ReadAllText(file));
        var vectors = document.RootElement.GetProperty("vectors").EnumerateArray().ToArray();
        vectors.Should().HaveCountGreaterThanOrEqualTo(2);

        foreach (var vector in vectors)
        {
            byte[] Hex(string name) => Convert.FromHexString(vector.GetProperty(name).GetString()!);
            var (code, seconds, proof) = (Hex("code"), vector.GetProperty("seconds").GetInt32(), Hex("proof"));

            var message = PrelogonProof.Message(
                vector.GetProperty("device").GetString()!, vector.GetProperty("session").GetUInt32(), code, seconds);

            message.Should().Equal(Hex("message"));
            UnlockProof.Encode(code, seconds, proof.AsSpan(^UnlockProof.SignatureBytes)).Should().Equal(proof);
            var key = PublicKey.Import(SignatureAlgorithm.Ed25519, Hex("publicKey"), KeyBlobFormat.RawPublicKey);
            SignatureAlgorithm.Ed25519.Verify(key, message, proof.AsSpan(35)).Should().BeTrue();
            SignatureAlgorithm.Ed25519.Verify(key, message, Hex("lockScreenProof").AsSpan(35)).Should().BeFalse();
        }
    }
}
