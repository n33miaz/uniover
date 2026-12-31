namespace UniOver.Modules.Devices.Ports;

/// <summary>
/// Uma abertura da rota de presença ainda não registrada. Começa antes de validar o token e acaba no registro da conexão
/// ou no <see cref="Dispose"/>; repetir o <see cref="Dispose"/> não faz nada.
/// </summary>
public sealed class PresenceAdmission : IDisposable
{
    private readonly Action<PresenceAdmission> _release;

    internal PresenceAdmission(long mark, Action<PresenceAdmission> release)
    {
        Mark = mark;
        _release = release;
    }

    /// <summary>As revogações vistas quando a abertura começou.</summary>
    internal long Mark { get; }

    /// <summary>The hash of the credential this opening presented, for a channel that checks it again when it takes its place.</summary>
    internal byte[]? CredentialHash { get; set; }

    public void Dispose() => _release(this);
}
