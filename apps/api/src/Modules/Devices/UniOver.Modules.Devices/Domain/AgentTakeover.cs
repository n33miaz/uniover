namespace UniOver.Modules.Devices.Domain;

/// <summary>Um agente da conta de quem aprova, ainda não revogado, como a regra da substituição o enxerga.</summary>
public sealed record TakeoverCandidate(Guid Id, string Name, string Platform, string? MachineHash, bool Connected);

/// <summary>
/// Regra pura da reinstalação no mesmo PC (ADR 0030): qual agente antigo o novo substitui, ou nenhum. Quem chama já filtrou
/// os candidatos pela conta de quem aprova e tirou os revogados; aqui não há banco, relógio nem presença global.
/// </summary>
public static class AgentTakeover
{
    public const int MachineHashLength = 64;

    /// <summary>64 caracteres hexadecimais minúsculos (um SHA-256): qualquer outra forma é recusada na borda.</summary>
    public static bool IsValidMachineHash(string? value) =>
        value is { Length: MachineHashLength } && value.All(c => c is (>= '0' and <= '9') or (>= 'a' and <= 'f'));

    /// <summary>
    /// O agente a substituir: só com a identidade do PC no pedido novo, só um agente desligado e da mesma plataforma, pelo mesmo
    /// hash ou, quando o antigo não tem hash, pelo mesmo nome. Hash diferente nunca cai para o nome. Zero ou mais de um
    /// candidato: nenhum (o pareamento segue normal).
    /// </summary>
    public static Guid? Choose(string? machineHash, string name, string platform, IEnumerable<TakeoverCandidate> candidates)
    {
        ArgumentNullException.ThrowIfNull(candidates);
        if (!IsValidMachineHash(machineHash))
        {
            return null;
        }

        var matches = candidates
            .Where(c => !c.Connected && string.Equals(c.Platform, platform, StringComparison.Ordinal))
            .Where(c => c.MachineHash is null
                ? string.Equals(c.Name, name, StringComparison.OrdinalIgnoreCase)
                : string.Equals(c.MachineHash, machineHash, StringComparison.Ordinal))
            .Take(2)
            .ToList();
        return matches.Count == 1 ? matches[0].Id : null;
    }
}
