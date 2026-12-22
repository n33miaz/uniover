using System.Buffers.Binary;
using System.Text;

namespace UniOver.Modules.Devices.Features.UnlockApproval;

/// <summary>
/// Os bytes da prova de desbloqueio (ADR 0041), iguais aos que o ajudante confere em
/// <c>core/pc/unlock_gate.py</c>. Os dois lados são testados contra
/// <c>contracts/agent/secure-desktop/vectors/unlock-proof.v1.json</c>.
/// </summary>
internal static class UnlockProof
{
    public const byte Version = 1;
    public const int CodeBytes = 32;
    public const int SignatureBytes = 64;
    public const int MaxDeviceBytes = 255;

    /// <summary>Janela mais longa que uma prova pode assinar: o ajudante recusa uma maior em vez de encurtá-la.</summary>
    public const int MaxSeconds = 120;

    /// <summary>Provas por aprovação: uma por conexão que o ajudante atende.</summary>
    public const int MaxCodes = 4;

    private static ReadOnlySpan<byte> Domain => "uniover-unlock-proof-v1\0"u8;

    /// <summary>O que a chave assina: domínio, PC, sessão do Windows, código e janela.</summary>
    public static byte[] Message(string device, uint session, ReadOnlySpan<byte> code, int seconds)
    {
        ArgumentNullException.ThrowIfNull(device);
        Check(code, seconds);
        var name = Encoding.UTF8.GetBytes(device);
        if (name.Length is 0 or > MaxDeviceBytes)
        {
            throw new ArgumentException("Identificador do PC fora do limite.", nameof(device));
        }

        var message = new byte[Domain.Length + 1 + name.Length + sizeof(uint) + CodeBytes + sizeof(ushort)];
        var rest = message.AsSpan();
        Domain.CopyTo(rest);
        rest = rest[Domain.Length..];
        rest[0] = (byte)name.Length;
        name.CopyTo(rest[1..]);
        rest = rest[(1 + name.Length)..];
        BinaryPrimitives.WriteUInt32LittleEndian(rest, session);
        code.CopyTo(rest[sizeof(uint)..]);
        BinaryPrimitives.WriteUInt16LittleEndian(rest[(sizeof(uint) + CodeBytes)..], (ushort)seconds);
        return message;
    }

    /// <summary>A prova que viaja: versão, código, janela e assinatura (99 bytes, sempre).</summary>
    public static byte[] Encode(ReadOnlySpan<byte> code, int seconds, ReadOnlySpan<byte> signature)
    {
        Check(code, seconds);
        if (signature.Length != SignatureBytes)
        {
            throw new ArgumentException("Assinatura fora do formato.", nameof(signature));
        }

        var proof = new byte[1 + CodeBytes + sizeof(ushort) + SignatureBytes];
        proof[0] = Version;
        code.CopyTo(proof.AsSpan(1));
        BinaryPrimitives.WriteUInt16LittleEndian(proof.AsSpan(1 + CodeBytes), (ushort)seconds);
        signature.CopyTo(proof.AsSpan(1 + CodeBytes + sizeof(ushort)));
        return proof;
    }

    private static void Check(ReadOnlySpan<byte> code, int seconds)
    {
        if (code.Length != CodeBytes)
        {
            throw new ArgumentException("Código fora do formato.", nameof(code));
        }

        ArgumentOutOfRangeException.ThrowIfLessThan(seconds, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(seconds, MaxSeconds);
    }
}
