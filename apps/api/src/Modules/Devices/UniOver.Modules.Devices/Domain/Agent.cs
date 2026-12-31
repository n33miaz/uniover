namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// Um agente pareado. O slug é o <c>agentId</c> do envelope. O hash do token só existe depois que o agente recolhe
/// o token na consulta aprovada; até lá (e depois da revogação) nenhum token vale.
/// </summary>
public sealed class Agent
{
    public const int ReasonMax = 100;
    public const int WakeMacLength = 17;

    // Para o EF Core materializar a linha.
    private Agent()
    {
    }

    public Guid Id { get; private set; }

    public string Slug { get; private set; } = string.Empty;

    public string Name { get; private set; } = string.Empty;

    public string Platform { get; private set; } = string.Empty;

    /// <summary>SHA-256 do token de dispositivo; nulo até o token ser entregue.</summary>
    public byte[]? TokenHash { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public Guid PairedBy { get; private set; }

    /// <summary>
    /// Identidade do PC dita pelo agente no pareamento (ADR 0030); nula nos agentes anteriores. Não é credencial: só ajuda
    /// a achar o agente antigo do mesmo PC quando o dono aprova a reinstalação.
    /// </summary>
    public string? MachineHash { get; private set; }

    /// <summary>
    /// The network address another PC of the house targets to wake this one (ADR 0027), as the last <c>hello</c> that carried it
    /// said. Kept because it is only useful while this PC is off. Never logged, never returned by any route, erased on revocation.
    /// </summary>
    public string? WakeMac { get; private set; }

    public DateTimeOffset? RevokedAt { get; private set; }

    public Guid? RevokedBy { get; private set; }

    public string? RevokeReason { get; private set; }

    public bool IsRevoked => RevokedAt is not null;

    /// <summary>
    /// SHA-256 do token de presença em uso pelo serviço de presença do PC (ADR 0025). Nulo sem serviço instalado. Esse
    /// token só abre a rota de presença: nunca o canal do agente.
    /// </summary>
    public byte[]? PresenceTokenHash { get; private set; }

    /// <summary>
    /// SHA-256 do token de presença emitido e ainda não usado. O token em uso segue valendo até o novo aparecer na
    /// rota de presença: se a instalação com elevação não termina (o dono recusa o UAC), o serviço já instalado não cai.
    /// </summary>
    public byte[]? PresencePendingHash { get; private set; }

    /// <summary>Quando o último token de presença foi emitido.</summary>
    public DateTimeOffset? PresenceIssuedAt { get; private set; }

    /// <summary>
    /// SHA-256 of the credential in use by the network component of the sign-in screen (ADR 0046). It opens only the channel of that
    /// component.
    /// </summary>
    public byte[]? PrelogonCredentialHash { get; private set; }

    /// <summary>SHA-256 of the credential issued and not used yet: it takes the place of the one in use on its first use.</summary>
    public byte[]? PrelogonPendingHash { get; private set; }

    /// <summary>O id é decidido por quem cria porque a aprovação o grava também no pareamento.</summary>
    public static Agent Create(
        Guid id, string slug, string name, string platform, Guid pairedBy, DateTimeOffset now, string? machineHash = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        if (!AgentSlug.IsValid(slug))
        {
            throw new ArgumentException("Slug fora do padrão do envelope.", nameof(slug));
        }

        return new Agent
        {
            Id = id,
            Slug = slug,
            Name = name,
            Platform = platform,
            CreatedAt = now,
            PairedBy = pairedBy,
            MachineHash = machineHash,
        };
    }

    /// <summary>Troca o nome e devolve <c>true</c>; o mesmo nome não muda nada. O slug, que é o <c>agentId</c> do envelope, fica.</summary>
    public bool Rename(string name)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        if (IsRevoked)
        {
            throw new InvalidOperationException("Um agente revogado não muda de nome.");
        }

        if (string.Equals(Name, name, StringComparison.Ordinal))
        {
            return false;
        }

        Name = name;
        return true;
    }

    public void IssueToken(byte[] tokenHash)
    {
        ArgumentNullException.ThrowIfNull(tokenHash);
        if (IsRevoked || TokenHash is not null)
        {
            throw new InvalidOperationException("Este agente não pode receber token.");
        }

        TokenHash = tokenHash;
    }

    /// <summary>
    /// Emite um token de presença: ele fica pendente até o primeiro uso na rota de presença, que o promove a token em uso
    /// numa gravação condicionada (ver <c>PresenceTokenValidator</c>). Um pendente anterior, nunca usado, é trocado. Só
    /// para um agente que já recebeu o token de dispositivo e não foi revogado.
    /// </summary>
    public void IssuePresenceToken(byte[] tokenHash, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(tokenHash);
        if (IsRevoked || TokenHash is null)
        {
            throw new InvalidOperationException("Este agente não pode receber token de presença.");
        }

        PresencePendingHash = tokenHash;
        PresenceIssuedAt = now;
    }

    /// <summary>Issues a credential for the network component of the sign-in screen, pending until its first use.</summary>
    public void IssuePrelogonCredential(byte[] credentialHash)
    {
        ArgumentNullException.ThrowIfNull(credentialHash);
        if (IsRevoked || TokenHash is null)
        {
            throw new InvalidOperationException("This agent cannot receive a credential for the sign-in screen.");
        }

        PrelogonPendingHash = credentialHash;
    }

    /// <summary>Tira o token de presença (o em uso e o pendente). Devolve <c>false</c> quando não havia nenhum.</summary>
    public bool RevokePresenceToken()
    {
        if (PresenceTokenHash is null && PresencePendingHash is null)
        {
            return false;
        }

        PresenceTokenHash = null;
        PresencePendingHash = null;
        return true;
    }

    /// <summary>Revoga e devolve <c>true</c>; já revogado não muda nada (a revogação é idempotente).</summary>
    public bool Revoke(DateTimeOffset now, Guid revokedBy, string? reason)
    {
        if (IsRevoked)
        {
            return false;
        }

        RevokedAt = now;
        RevokedBy = revokedBy;
        RevokeReason = AuditText.Truncate(reason, ReasonMax);
        WakeMac = null;
        return true;
    }
}
