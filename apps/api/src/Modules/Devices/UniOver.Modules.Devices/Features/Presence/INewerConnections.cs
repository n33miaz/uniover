namespace UniOver.Modules.Devices.Features.Presence;

/// <summary>
/// Diz se o agente já abriu uma conexão mais nova, em qualquer instância da API. Na troca de instância o agente abre a conexão
/// na nova antes de fechar a da antiga: a antiga pergunta aqui antes de dar a queda dele como certa.
/// </summary>
internal interface INewerConnections
{
    /// <summary>Se há conexão do agente aberta depois de <paramref name="since"/>. Na dúvida (banco fora do ar), <c>false</c>.</summary>
    Task<bool> HasNewerThanAsync(string agentId, DateTimeOffset since, CancellationToken cancellationToken);
}
