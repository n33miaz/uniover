using System.Net;
using System.Net.Sockets;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// A instalação que uma pessoa começou na página <c>/conectar</c> já com a conta aberta. É o elo entre aquela página e o
/// computador que sai dela: um só, gravado na mesma transação da aprovação.
/// </summary>
public sealed class ConnectSession
{
    // Para o EF Core materializar a linha.
    private ConnectSession()
    {
    }

    public Guid Id { get; private set; }

    /// <summary>De quem é a página; sem chave estrangeira (usuário é outro módulo).</summary>
    public Guid UserId { get; private set; }

    /// <summary>A conta é de convidado: o computador entra com as regras da aprovação do próprio convidado.</summary>
    public bool Guest { get; private set; }

    public string? Ip { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset ExpiresAt { get; private set; }

    /// <summary>Hash do bilhete de uso único em vigor; o segredo só existe na resposta que o entregou.</summary>
    public byte[]? TicketHash { get; private set; }

    public DateTimeOffset? TicketExpiresAt { get; private set; }

    public DateTimeOffset? LinkedAt { get; private set; }

    public Guid? AgentId { get; private set; }

    public static ConnectSession Create(Guid userId, bool guest, string? ip, DateTimeOffset now, TimeSpan validFor) => new()
    {
        Id = IdGenerator.NewId(),
        UserId = userId,
        Guest = guest,
        Ip = AuditText.Truncate(ip, AuditText.IpMax),
        CreatedAt = now,
        ExpiresAt = now + validFor,
    };

    /// <summary>
    /// Os dois endereços são da mesma rede? No IPv4 a casa inteira sai pelo mesmo endereço; no IPv6 cada aparelho tem o seu e o
    /// que a casa divide é o prefixo de 64 bits. Sem um dos dois, não.
    /// </summary>
    public static bool SameNetwork(string? left, string? right)
    {
        if (!IPAddress.TryParse(left, out var a) || !IPAddress.TryParse(right, out var b))
        {
            return false;
        }

        a = a.IsIPv4MappedToIPv6 ? a.MapToIPv4() : a;
        b = b.IsIPv4MappedToIPv6 ? b.MapToIPv4() : b;
        if (a.AddressFamily != b.AddressFamily)
        {
            return false;
        }

        return a.AddressFamily == AddressFamily.InterNetworkV6
            ? a.GetAddressBytes().AsSpan(0, 8).SequenceEqual(b.GetAddressBytes().AsSpan(0, 8))
            : a.Equals(b);
    }
}
