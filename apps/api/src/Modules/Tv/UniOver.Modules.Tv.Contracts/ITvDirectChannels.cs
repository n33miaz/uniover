namespace UniOver.Modules.Tv.Contracts;

/// <summary>A TV que uma pessoa pode controlar pelo canal direto, e o agente (o computador) que a controla.</summary>
public sealed record TvDirectTarget(Guid TvId, string AgentSlug);

/// <summary>
/// A porta do módulo TV para o canal direto, que mora no Devices (ele conhece o agente, não as TVs nem as permissões delas).
/// Quem decide se uma pessoa pode mandar tecla àquela TV é o módulo TV, na hora da oferta; o canal só carrega o resultado. O uso do
/// canal chega à trilha da TV pelo evento <c>devices.tv-direct-used.v1</c>, não por esta porta.
/// </summary>
public interface ITvDirectChannels
{
    /// <summary>
    /// A TV <paramref name="tvId"/> (ou a única/padrão que a pessoa vê, se nulo), se ela pode controlá-la agora: tem
    /// <c>tv:control</c> e a TV é dela ou foi compartilhada com ela (o papel da conta não conta). Nulo quando não pode: o canal não leva TV. Also null when a family shares the TV with the person and
    /// that ends before the longest channel would: the commands go by the cloud.
    /// </summary>
    Task<TvDirectTarget?> ResolveAsync(Guid userId, Guid? tvId, CancellationToken cancellationToken = default);
}

/// <summary>
/// Pessoas deixaram de poder controlar a TV de um computador (filiação retirada, TV apagada ou computador trocado). Sai pela outbox
/// do módulo TV, na MESMA transação da mudança, e o Devices fecha (ou reabre só com o que sobrou) os canais diretos delas com o escopo
/// da TV: o aviso não se perde se o processo cair, e a entrega é repetida até dar certo. Imutável depois de publicado.
/// </summary>
/// <param name="AgentSlug">O computador cuja TV deixou de ser delas.</param>
/// <param name="UserIds">Quem perdeu; nulo quando é todo mundo (TV apagada ou computador trocado).</param>
public sealed record TvDirectAccessRemoved(
    Guid Id, DateTimeOffset OccurredAt, string AgentSlug, IReadOnlyList<Guid>? UserIds) : UniOver.SharedKernel.IIntegrationEvent
{
    public const string EventType = "tv.direct-access-removed.v1";

    public string Type => EventType;
}
