using System.Collections.Frozen;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Quem pede: a conta, o login (a sessão de arquivos é dele) e de onde.</summary>
/// <param name="Confirmed">Se o login confirmou com a passkey há pouco; só é perguntado para abrir a sessão de arquivos.</param>
internal sealed record PcFilesCaller(Guid UserId, Guid? Family, ClientInfo Client, Func<Task<bool>> Confirmed);

/// <summary>O que um pedido de arquivos manda ao agente e o que espera dele.</summary>
/// <param name="AnswerType">O tipo da mensagem com dados que o agente manda antes do resultado; nulo se só o resultado importa.</param>
/// <param name="AuditEvent">A linha da trilha; nulo para o que só lê ou cancela (a abertura da sessão tem a sua).</param>
internal sealed record PcFilesCommand(
    OutboundMessage Message, TimeSpan Timeout, string? AnswerType = null, string? AuditEvent = null, Func<JsonElement, IResult>? Answer = null);

/// <summary>Respostas de erro dos arquivos do PC, com os <c>type</c> estáveis que a tela reconhece.</summary>
internal static class PcFilesProblems
{
    public const string DisabledType = "pc-files-disabled";

    public const string RefusedType = "pc-files-refused";

    /// <summary>
    /// Os códigos com que o agente recusa um item ou uma troca (<c>contracts/README.md</c>); <c>unsupported</c> é o que está desligado no PC. Só estes vão adiante: outro texto que venha no
    /// lugar do código não chega à resposta nem ao registro.
    /// </summary>
    public static FrozenSet<string> Reasons { get; } = new[]
    {
        "busy", "changed", "cloud", "corrupt", "denied", "exists", "hidden", "link", "missing", "name", "no_space", "place", "too_big", "too_long",
        "unsupported",
    }.ToFrozenSet(StringComparer.Ordinal);

    public static IResult Disabled() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "A troca de arquivos com o PC está desativada.",
        type: ProblemDetailsExtensions.TypeBase + DisabledType);

    /// <summary>O PC recusou por uma regra dele; <c>reason</c> diz qual e, sem espaço no disco, <c>missingBytes</c> diz quanto falta.</summary>
    public static IResult Refused(string reason, long? missingBytes)
    {
        var extensions = new Dictionary<string, object?> { ["reason"] = reason };
        if (missingBytes is not null)
        {
            extensions["missingBytes"] = missingBytes;
        }

        return Results.Problem(
            statusCode: StatusCodes.Status409Conflict,
            title: "O PC recusou este pedido de arquivos.",
            type: ProblemDetailsExtensions.TypeBase + RefusedType,
            extensions: extensions);
    }
}

/// <summary>
/// O controle dos arquivos do PC: listar, mudar, começar e cancelar. Os bytes nunca passam por aqui (vão pelo canal direto <c>files</c>). A
/// permissão <c>pc:files</c> já foi conferida na rota; aqui ficam a chave da API, o PC da própria pessoa, a capacidade do agente, a sessão de
/// arquivos e a trilha. Nem a trilha nem o registro levam nome, caminho ou texto do agente.
/// </summary>
internal sealed partial class PcFilesHandler(
    PcAgentResolver resolver,
    PcFilesSessions sessions,
    PcFilesInbox inbox,
    IAgentGateway gateway,
    PairingAuditWriter audit,
    DevicesDbContext db,
    TimeProvider time,
    PcOriginReader origins,
    IOptions<DevicesModuleOptions> options,
    ILogger<PcFilesHandler> logger,
    IHostApplicationLifetime lifetime,
    PcUsageLedger usage)
{
    /// <summary>Ler uma pasta grande ou conferir o que já chegou de um arquivo: mais folga que um comando de entrada.</summary>
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(10);

    /// <summary>Mover e copiar dentro do PC. Passando disto o app recebe 504, e o PC segue até o fim ou até o cancelamento.</summary>
    public static readonly TimeSpan ChangeTimeout = TimeSpan.FromSeconds(30);

    /// <summary>
    /// O maior corpo que cabe, com o envelope, nos 64 KB que o agente aceita por mensagem: acima disso ele derrubaria a conexão inteira.
    /// </summary>
    public const int MaxBodyLength = 60 * 1024;

    private const string FailedSuffix = "_failed";
    private const string RefusedSuffix = "_refused";

    public async Task<IResult> RunAsync(PcFilesCaller caller, PcFilesCommand command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(command);

        if (!options.Value.PcFiles)
        {
            return PcFilesProblems.Disabled();
        }

        if (command.Message.Body.GetRawText().Length > MaxBodyLength)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["names"] = ["São nomes demais para um pedido só. Divida em partes."],
            });
        }

        var target = await resolver.ResolveAsync(caller.UserId, cancellationToken);
        if (target is null)
        {
            return resolver.Missing();
        }

        // Os arquivos ficam com quem pareou o PC (ADR 0050). A rota já recusa quem o recebeu; aqui fica a regra.
        if (target.IsShared)
        {
            return PcProblems.NotShared();
        }

        if (!target.Connected)
        {
            return RemoteCareProblems.Offline();
        }

        // O dono do PC aprova cada aparelho para os arquivos: sem saber perguntar, ou sem aparelho a mostrar, nada é enviado.
        var now = time.GetUtcNow();
        if ((PcControlHandler.CapabilityProblem(target.HelloAt, target.Capabilities, PcMessages.FilesCapability, now)
            ?? PcControlHandler.CapabilityProblem(target.HelloAt, target.Capabilities, PcMessages.DeviceCapability, now)) is { } problem)
        {
            return problem;
        }

        var origin = origins.Read();
        if (origin.DeviceId is null || caller.Family is not { } family)
        {
            return PcProblems.DeviceRefused(PcProblems.DeviceUnknownCode);
        }

        var opening = !sessions.Renew(caller.UserId, family, target.AgentId);
        if (opening && !await caller.Confirmed())
        {
            return PcProblems.StepUpRequired(PcFilesEndpoints.StepUpAction);
        }

        return await SendAsync(caller, family, command, target, origin, opening, cancellationToken);
    }

    /// <summary>
    /// Diz se os arquivos estão ativos no PC ou os desliga. Nenhum dos dois dá acesso a um arquivo: por isso não pedem a passkey, não abrem a
    /// sessão de arquivos e valem também com os arquivos desligados no PC (o agente deixa de declarar <c>pc.files.v1</c>).
    /// </summary>
    public async Task<IResult> AccessAsync(Guid userId, bool turnOff, CancellationToken cancellationToken)
    {
        if (!options.Value.PcFiles)
        {
            return PcFilesProblems.Disabled();
        }

        var target = await resolver.ResolveAsync(userId, cancellationToken);
        if (target is null)
        {
            return resolver.Missing();
        }

        if (target.IsShared)
        {
            return PcProblems.NotShared();
        }

        if (!target.Connected)
        {
            return RemoteCareProblems.Offline();
        }

        if (PcControlHandler.CapabilityProblem(target.HelloAt, target.Capabilities, PcMessages.FilesAccessCapability, time.GetUtcNow()) is { } problem)
        {
            return problem;
        }

        var message = turnOff ? PcMessages.FilesAccessOff() : PcMessages.FilesAccessQuery();
        var origin = origins.Read();
        using var pending = inbox.Expect(target.Slug, message.RequestId!.Value, AgentMessageTypes.PcFilesAccessV1);
        var started = time.GetTimestamp();

        // Desligar segue até o fim mesmo que o app largue o pedido: o PC age assim mesmo.
        var reply = await gateway.RequestAsync(
            target.Slug,
            PcMessages.WithOrigin(message, target.Capabilities, origin, withOperation: true),
            RequestTimeout,
            turnOff ? lifetime.ApplicationStopping : cancellationToken);
        var elapsedMs = (long)time.GetElapsedTime(started).TotalMilliseconds;
        var code = reply.IsFailure ? reply.Error.Code : reply.Value.Error?.Code;
        var outcome = OutcomeOf(reply.IsSuccess, code);
        LogOperation(origin.OperationId, message.Type, elapsedMs, outcome);
        if (reply.IsFailure)
        {
            return PcProblems.FromGateway(reply.Error);
        }

        if (PcProblems.IsDeviceRefusal(code))
        {
            return PcProblems.DeviceRefused(code!);
        }

        return reply.Value.Ok && pending.Take() is { } body
            ? TypedResults.Ok(body.Deserialize<PcFilesAccess>(JsonSerializerOptions.Web))
            : RemoteCareProblems.CommandFailed(null);
    }

    private async Task<IResult> SendAsync(
        PcFilesCaller caller, Guid family, PcFilesCommand command, PcTarget target, PcOrigin origin, bool opening, CancellationToken cancellationToken)
    {
        using var pending = command.AnswerType is { } type ? inbox.Expect(target.Slug, command.Message.RequestId!.Value, type) : null;
        var outbound = PcMessages.WithOrigin(command.Message, target.Capabilities, origin, withOperation: true);
        var started = time.GetTimestamp();

        // O que deixa linha na trilha é esperado mesmo que o app largue o pedido: o PC age assim mesmo.
        var wait = command.AuditEvent is null && !opening ? cancellationToken : lifetime.ApplicationStopping;
        var reply = await gateway.RequestAsync(target.Slug, outbound, command.Timeout, wait);
        var elapsedMs = (long)time.GetElapsedTime(started).TotalMilliseconds;
        var code = reply.IsFailure ? reply.Error.Code : reply.Value.Error?.Code;
        var outcome = OutcomeOf(reply.IsSuccess, code);
        LogOperation(origin.OperationId, command.Message.Type, elapsedMs, outcome);

        if (reply.IsFailure)
        {
            // Sem resposta no prazo o PC pode ter agido; nas outras falhas nada saiu daqui.
            if (code == AgentErrors.TimeoutCode)
            {
                await RecordAsync(caller, target, command.AuditEvent, opening ? PairingEvents.PcFilesSessionOpenedFailed : null, FailedSuffix);
            }

            return PcProblems.FromGateway(reply.Error);
        }

        if (PcProblems.IsDeviceRefusal(code))
        {
            // O aparelho não vale para os arquivos: a sessão que houver acaba. A pergunta ainda aberta no PC não é uma recusa.
            sessions.Close(caller.UserId, login => login == family);
            if (code == PcProblems.DeviceDeniedCode)
            {
                await RecordAsync(caller, target, command.AuditEvent, opening ? PairingEvents.PcFilesSessionOpenedRefused : null, RefusedSuffix);
            }

            return PcProblems.DeviceRefused(code!);
        }

        // Daqui em diante o PC atendeu este aparelho: a sessão está aberta, mesmo que ele recuse o item.
        var data = pending?.Take();
        if (opening)
        {
            sessions.Open(caller.UserId, family, target.AgentId);
        }

        var refused = !reply.Value.Ok && code is not null && PcFilesProblems.Reasons.Contains(code);
        var done = reply.Value.Ok && (command.Answer is null || data is not null);
        await RecordAsync(
            caller, target, command.AuditEvent, opening ? PairingEvents.PcFilesSessionOpened : null,
            done ? string.Empty : refused ? RefusedSuffix : FailedSuffix);

        if (done)
        {
            // Só o que age conta no tempo de uso: a tela aberta repete a leitura das pastas.
            if (command.AuditEvent is not null)
            {
                usage.Command(caller.UserId, target.AgentId);
            }

            return command.Answer is { } answer ? answer(data!.Value) : TypedResults.NoContent();
        }

        return refused
            ? PcFilesProblems.Refused(code!, data is { } body && body.TryGetProperty("missingBytes", out var missing) ? missing.GetInt64() : null)
            : RemoteCareProblems.CommandFailed(null);
    }

    /// <summary>Uma linha para a abertura da sessão e uma para a ação, no mesmo commit; sem nenhuma das duas, nada é gravado.</summary>
    private async Task RecordAsync(PcFilesCaller caller, PcTarget target, string? action, string? session, string outcome)
    {
        if (session is not null)
        {
            audit.Add(session, caller.Client, agentId: target.AgentId, userId: caller.UserId);
        }

        if (action is not null)
        {
            audit.Add(action + outcome, caller.Client, agentId: target.AgentId, userId: caller.UserId);
        }

        if (session is not null || action is not null)
        {
            await db.SaveChangesAsync(CancellationToken.None);
        }
    }

    /// <summary>O resultado em texto fixo: o código do agente vem do fio, e só os conhecidos vão ao registro.</summary>
    private static string OutcomeOf(bool delivered, string? code) =>
        code is null ? "ok" : !delivered || PcFilesProblems.Reasons.Contains(code) || PcProblems.IsDeviceRefusal(code) ? code : "falhou";

    [LoggerMessage(Level = LogLevel.Information, Message = "Arquivos do PC, operação {OperationId}: {Type}; {ElapsedMs} ms; resultado {Outcome}.")]
    private partial void LogOperation(string operationId, string type, long elapsedMs, string outcome);
}
