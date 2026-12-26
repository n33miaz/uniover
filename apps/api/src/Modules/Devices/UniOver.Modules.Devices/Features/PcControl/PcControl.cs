using System.Globalization;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Os limites do contrato <c>pc.*</c>: o que a API deixaria passar e o contrato recusar viraria 500 em vez de 400.</summary>
internal static class PcValidator
{
    public const int MaxPointer = 2000;
    public const int MaxScroll = 1200;
    public const int MaxTextLength = 200;
    public const int MaxModifiers = 4;
    public const int MaxClickModifiers = 3;
    public const int MaxSteps = 10;
    public const int MaxKeyRepeat = 50;
    public const int MaxErase = 200;
    public const int MaxGapMs = 400;
    public const int MaxZoomSteps = 12;
    public const int MaxVolumeLevel = 100;
    public const int EpochLength = 16;

    /// <summary>Os limites do desligamento agendado, em segundos: um minuto e um dia.</summary>
    public const int MinPowerDelaySeconds = 60;
    public const int MaxPowerDelaySeconds = 86400;

    public static Dictionary<string, string[]> Pointer(PcPointerRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        Range(errors, "dx", request?.Dx, MaxPointer, required: true);
        Range(errors, "dy", request?.Dy, MaxPointer, required: true);
        Range(errors, "scrollX", request?.ScrollX, MaxScroll, required: false);
        Range(errors, "scrollY", request?.ScrollY, MaxScroll, required: false);
        CheckSeq(errors, request?.Seq);
        return errors;
    }

    public static Dictionary<string, string[]> Click(PcClickRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckNumbering(errors, request?.Seq, request?.Epoch);
        if (request?.Button is null || !PcMessages.Buttons.ContainsKey(request.Button))
        {
            errors["button"] = ["Escolha LEFT, RIGHT ou MIDDLE."];
        }

        if (request?.Action is not null && !PcMessages.ClickActions.ContainsKey(request.Action))
        {
            errors["action"] = ["Escolha CLICK, DOUBLE, DOWN ou UP."];
        }

        var modifiers = request?.Modifiers ?? [];
        if (modifiers.Length > MaxClickModifiers
            || modifiers.Any(m => m is null || !PcMessages.ClickModifiers.ContainsKey(m))
            || modifiers.Distinct(StringComparer.Ordinal).Count() != modifiers.Length)
        {
            errors["modifiers"] = ["Use CTRL, ALT ou SHIFT, sem repetir."];
        }

        if (request?.GapMs is { } gap && (gap < 0 || gap > MaxGapMs))
        {
            errors["gapMs"] = [$"Use de 0 a {MaxGapMs} ms."];
        }

        // Segurar e soltar o botão (o arrastar) nunca leva modificador nem intervalo: um modificador apertado numa ponta e solto na
        // outra seria mais um caminho para a tecla ficar presa.
        if ((modifiers.Length > 0 || request?.GapMs is > 0)
            && request?.Action is not null
            && PcMessages.ClickActions.TryGetValue(request.Action, out var action)
            && action is PcClickV1BodyAction.Down or PcClickV1BodyAction.Up
            && !errors.ContainsKey("action"))
        {
            errors["action"] = ["Modificador e intervalo só valem com CLICK ou DOUBLE."];
        }

        return errors;
    }

    public static Dictionary<string, string[]> Key(PcKeyRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckNumbering(errors, request?.Seq, request?.Epoch);
        CheckTarget(errors, request?.Target);
        if (request?.Key is null || !PcMessages.KeysV2.ContainsKey(request.Key))
        {
            errors["key"] = ["Escolha uma tecla da lista."];
        }

        var modifiers = request?.Modifiers ?? [];
        if (modifiers.Length > MaxModifiers
            || modifiers.Any(m => m is null || !PcMessages.Modifiers.ContainsKey(m))
            || modifiers.Distinct(StringComparer.Ordinal).Count() != modifiers.Length)
        {
            errors["modifiers"] = ["Use CTRL, ALT, SHIFT ou WIN, sem repetir."];
        }

        if (request?.Repeat is { } repeat && (repeat < 1 || repeat > MaxKeyRepeat))
        {
            errors["repeat"] = [$"Use de 1 a {MaxKeyRepeat} repetições."];
        }

        if (request?.Action is not null)
        {
            if (!PcMessages.KeyActions.TryGetValue(request.Action, out var action))
            {
                errors["action"] = ["Escolha PRESS, DOWN ou UP."];
            }
            else if (action != PcKeyV2BodyAction.Press)
            {
                // Segurar e soltar só valem para os modificadores, sozinhos: o agente nunca prende uma letra.
                if (request.Key is not null && !PcMessages.HoldableKeys.Contains(request.Key))
                {
                    errors["action"] = ["Só dá para segurar ou soltar CTRL, ALT, SHIFT ou WIN."];
                }

                if (modifiers.Length > 0 && !errors.ContainsKey("modifiers"))
                {
                    errors["modifiers"] = ["Ao segurar ou soltar uma tecla, não use modificadores."];
                }

                if (request.Repeat is > 1 && !errors.ContainsKey("repeat"))
                {
                    errors["repeat"] = ["Ao segurar ou soltar uma tecla, não repita."];
                }
            }
        }

        return errors;
    }

    public static Dictionary<string, string[]> KeyRelease(PcKeyReleaseRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckNumbering(errors, request?.Seq, request?.Epoch);
        if (request?.Key is null || !PcMessages.HoldableKeys.Contains(request.Key))
        {
            errors["key"] = ["Escolha CTRL, ALT, SHIFT ou WIN."];
        }

        return errors;
    }

    public static Dictionary<string, string[]> Text(PcTextRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckNumbering(errors, request?.Seq, request?.Epoch);
        CheckTarget(errors, request?.Target);
        var text = request?.Text;
        if (request?.Erase is { } erase && (erase < 0 || erase > MaxErase))
        {
            errors["erase"] = [$"Use de 0 a {MaxErase} caracteres a apagar."];
        }

        if (request?.Key is not null && !PcMessages.TextKeys.ContainsKey(request.Key))
        {
            errors["key"] = ["Escolha ENTER ou TAB."];
        }

        // O texto só pode faltar quando há o que apagar ou uma tecla no fim.
        if (string.IsNullOrEmpty(text))
        {
            if (!errors.ContainsKey("erase") && !errors.ContainsKey("key") && !PcMessages.TextEditsAnything(request))
            {
                errors["text"] = ["Informe o texto a digitar."];
            }
        }
        else if (text.EnumerateRunes().Count() > MaxTextLength)
        {
            errors["text"] = [$"O texto deve ter no máximo {MaxTextLength} caracteres."];
        }
        else if (text.Any(c => IsControl(c) && c is not ('\n' or '\t')))
        {
            // Quebra de linha e tabulação vão pela `pc.text.v3` (o app troca CRLF e CR por LF antes de mandar).
            errors["text"] = ["O texto não pode ter caracteres de controle além de quebra de linha e tabulação."];
        }

        return errors;
    }

    public static Dictionary<string, string[]> Media(PcMediaRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckNumbering(errors, request?.Seq, request?.Epoch);
        if (request?.Action is null || !PcMessages.MediaActions.ContainsKey(request.Action))
        {
            errors["action"] = ["Escolha uma ação de mídia da lista."];
        }

        if (request?.Steps is { } steps && (steps < 1 || steps > MaxSteps))
        {
            errors["steps"] = [$"Use de 1 a {MaxSteps} passos."];
        }

        return errors;
    }

    public static Dictionary<string, string[]> Zoom(PcZoomRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckNumbering(errors, request?.Seq, request?.Epoch);
        // Zero não é zoom: o contrato o recusa, e a API o barra aqui para o pedido não virar 500.
        if (request?.Steps is not { } steps || steps == 0 || Math.Abs(steps) > MaxZoomSteps)
        {
            errors["steps"] = [$"Use de -{MaxZoomSteps} a {MaxZoomSteps}, sem o zero."];
        }

        return errors;
    }

    public static Dictionary<string, string[]> Volume(PcVolumeRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckNumbering(errors, request?.Seq, request?.Epoch);
        if (request?.Level is { } level && (level < 0 || level > MaxVolumeLevel))
        {
            errors["level"] = [$"Use de 0 a {MaxVolumeLevel}."];
        }

        // Pelo menos um dos dois: um pedido vazio não faria nada e o contrato o recusa.
        if (request is null || (request.Level is null && request.Muted is null))
        {
            errors["level"] = ["Informe o nível (0 a 100) ou o mudo."];
        }

        return errors;
    }

    public const int MaxClipboardLength = 5000;

    public static Dictionary<string, string[]> Clipboard(PcClipboardWriteRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        var text = request?.Text;
        // O contrato proíbe o que o agente recusaria (vazio, grande demais, caractere de controle): a API barra antes, e o pedido não vira 500.
        if (string.IsNullOrEmpty(text) || text.Length > MaxClipboardLength)
        {
            errors["text"] = [$"Informe de 1 a {MaxClipboardLength} caracteres."];
        }
        else if (text.Any(c => char.IsControl(c) && c is not ('\t' or '\n' or '\r')))
        {
            errors["text"] = ["O texto não pode ter caracteres de controle."];
        }

        return errors;
    }

    public static Dictionary<string, string[]> Power(PcPowerRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        if (request?.Action is null || !PcMessages.PowerV2Actions.ContainsKey(request.Action))
        {
            errors["action"] = ["Escolha LOCK, SLEEP, HIBERNATE, SHUTDOWN, RESTART, LOGOFF, MONITOR_OFF ou CANCEL_SHUTDOWN."];
        }
        else if (PcMessages.ConfirmedPowerActions.Contains(request.Action) && request.Confirm != true)
        {
            // Suspender, hibernar, desligar, reiniciar e encerrar a sessão derrubam a conexão com o PC (e as duas últimas perdem o trabalho
            // aberto): sem a confirmação explícita nada é enviado.
            errors["confirm"] = ["Confirme para suspender, hibernar, desligar, reiniciar ou encerrar a sessão do PC."];
        }

        if (request?.CountdownId is { } countdownId && (request.Action != "CANCEL_SHUTDOWN" || countdownId == Guid.Empty))
        {
            errors["countdownId"] = ["Só o cancelamento leva a contagem, e ela é a que o desligamento ou o reinício devolveu."];
        }

        if (request?.DelaySeconds is { } delay
            && (request.Action != "SHUTDOWN" || delay is < MinPowerDelaySeconds or > MaxPowerDelaySeconds))
        {
            errors["delaySeconds"] = [$"Só o desligamento é agendado, para daqui a {MinPowerDelaySeconds} a {MaxPowerDelaySeconds} segundos."];
        }

        return errors;
    }

    /// <summary>O número e a época de um pedido de entrada: a época, quando vem, são 16 hexadecimais minúsculos.</summary>
    private static void CheckNumbering(Dictionary<string, string[]> errors, int? seq, string? epoch)
    {
        CheckSeq(errors, seq);
        if (epoch is not null && !IsEpoch(epoch))
        {
            errors["epoch"] = ["Use 16 caracteres hexadecimais minúsculos."];
        }
    }

    /// <summary>O programa que precisa estar na frente, quando vem: um dos que o agente reconhece.</summary>
    private static void CheckTarget(Dictionary<string, string[]> errors, string? target)
    {
        if (target is not null && !PcMessages.Targets.Contains(target))
        {
            errors["target"] = ["Escolha browser, spotify ou vlc."];
        }
    }

    internal static bool IsEpoch(string value) =>
        value.Length == EpochLength && value.All(c => c is (>= '0' and <= '9') or (>= 'a' and <= 'f'));

    private static void CheckSeq(Dictionary<string, string[]> errors, int? seq)
    {
        if (seq is < 0)
        {
            errors["seq"] = ["Use um número inteiro maior ou igual a zero."];
        }
    }

    private static void Range(Dictionary<string, string[]> errors, string field, int? value, int limit, bool required)
    {
        if (value is null)
        {
            if (required)
            {
                errors[field] = ["Informe um número inteiro."];
            }
        }
        else if (value < -limit || value > limit)
        {
            errors[field] = [string.Create(CultureInfo.InvariantCulture, $"Use de -{limit} a {limit}.")];
        }
    }

    private static bool IsControl(char c) => c <= '\u001f' || (c >= '\u007f' && c <= '\u009f');
}

/// <summary>
/// O caminho comum dos comandos do PC: acha o computador, entrega, e deixa a linha de auditoria dos que mexem na energia
/// ou abrem programas: uma linha de sucesso depois de o agente confirmar e, se ele recusar, falhar ou não responder a
/// tempo (pode ter agido mesmo assim), uma linha de tentativa que não deu certo. Sem sessão viva nada foi enviado e nada
/// é gravado. O movimento do mouse e as teclas não entram na trilha: seriam milhares de linhas sem valor, e o texto pode
/// ser senha (a linha de auditoria nem tem campo para ele). Nenhum comando espera o agente voltar de uma queda: sem
/// sessão viva agora, o pedido falha na hora e volta como "reconectando" (ver <see cref="AgentDelivery.Immediate"/> em
/// <see cref="PcMessages"/>). Isso não cobre a sessão meio aberta (o socket já morto que a API ainda não notou), que pode
/// entregar com atraso: quem descarta o <c>pc.*</c> velho, pela idade, é o agente (outra frente).
/// </summary>
internal sealed partial class PcControlHandler(
    PcAgentResolver resolver,
    PcAppsStore apps,
    PcVolumeStore volume,
    PcMediaStates media,
    PcClipboardInbox clipboard,
    IAgentGateway gateway,
    PairingAuditWriter audit,
    DevicesDbContext db,
    TimeProvider time,
    PcOriginReader origins,
    PcDeviceStates deviceStates,
    PcPowerCountdowns countdowns,
    PcPowerNotices powerNotices,
    IOptions<DevicesModuleOptions> options,
    ILogger<PcControlHandler> logger,
    IHostApplicationLifetime lifetime,
    PcHeldInputs held,
    PcMemberAccessEnder ender,
    PcMemberShutdowns shutdowns,
    IAccessGrants grants,
    PcUsageLedger usage,
    PcNearbyFinder? nearby = null)
{
    /// <summary>
    /// Quanto tempo depois do <c>hello</c> a falta de uma capacidade ainda pode ser só o agente acabando de subir: ele manda um
    /// segundo <c>hello</c> assim que a API lista a capacidade nova. Antes disso o pedido volta como "tente de novo", e não
    /// como "atualize o agente".
    /// </summary>
    public static readonly TimeSpan CapabilitySettle = TimeSpan.FromSeconds(10);

    /// <summary>O agente só executa uma chamada de sistema e responde.</summary>
    public static readonly TimeSpan CommandTimeout = TimeSpan.FromSeconds(5);

    /// <summary>Bloquear e agendar o desligamento chamam programas do Windows: um pouco mais de folga.</summary>
    public static readonly TimeSpan PowerTimeout = TimeSpan.FromSeconds(10);

    /// <param name="callerIp">De onde o app pergunta: sem PC próprio, é por ele que um PC de outra conta na mesma rede é reconhecido.</param>
    public async Task<IResult> StatusAsync(Guid userId, string? callerIp, CancellationToken cancellationToken)
    {
        var candidates = await resolver.CandidatesAsync(userId, cancellationToken);
        var target = resolver.InUse(candidates, userId);
        // O PC nomeado pode estar com o controle desligado e a pessoa ter outro ligado: a lista vai junto, para o app poder trocar.
        PcSummary[]? pcs = candidates.Count == 0
            ? null
            : [.. candidates.Select(c => new PcSummary(
                c.AgentId, c.Name, c.Connected, c.AgentId == target?.AgentId, c.Shared is not null, c.OwnerName,
                PcMemberScopeNames.ToWire(c.Shared ?? PcMemberScopes.All)))];

        // A energia (o desfecho e o agendamento) só é contada a quem pode mexer nela.
        var power = target?.Allows(PcMemberScopes.Power) == true;
        return TypedResults.Ok(target is null
            ? new PcStatusResponse(false, false, [], [], Pcs: pcs, Nearby: nearby is null ? null : await nearby.FindAsync(userId, callerIp, cancellationToken))
            : new PcStatusResponse(true, target.Connected, apps.Get(target.Slug), OptionalCapabilities(target), VolumeOf(target), SystemFamily(target.Os),
                target.Mouse is { } mouse ? new PcMouseSettings(mouse.Acceleration, mouse.Speed) : null, power ? powerNotices.Get(target.Slug) : null,
                target.Name, pcs, AgentId: target.AgentId, Schedule: power ? countdowns.ScheduleOf(target.Slug) : null));
    }

    /// <summary>
    /// Movimento do mouse: não espera nada, nem a resposta do agente (a próxima mensagem já está a caminho) nem a volta dele de
    /// uma queda (sem sessão agora falha na hora, e a tela descarta o movimento pendente), e não entra na auditoria.
    /// Movimento zero é repassado como qualquer outro (é o sinal de vida que a tela manda com o botão apertado).
    /// </summary>
    public async Task<IResult> PointerAsync(Guid userId, PcPointerRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        // O movimento zero também segue: a tela o manda a cada ~10 s enquanto um botão está apertado, e é ele que mantém
        // vivo o temporizador de soltura do agente.
        var (dx, dy, scrollX, scrollY) = (request.Dx!.Value, request.Dy!.Value, request.ScrollX ?? 0, request.ScrollY ?? 0);

        var target = await ReadyTargetAsync(userId, cancellationToken);
        if (target.Failure is not null)
        {
            return target.Failure;
        }

        // O agente descarta o movimento de um aparelho não aprovado sem responder (uma resposta por movimento só encheria o canal): quem
        // avisa é ele, com um estado por aparelho (`pc.device.state.v1`, renovado a cada 10 s), e daqui o app recebe o 403 também.
        var origin = origins.Read();
        if (origin.DeviceId is not null && deviceStates.RefusalFor(target.Slug, origin.DeviceId) is { } refusal)
        {
            return PcProblems.DeviceRefused(refusal);
        }

        // O movimento leva o aparelho (a aprovação no PC), mas nunca a operação: é alta taxa e não entra no registro.
        var message = PcMessages.WithOrigin(PcMessages.Pointer(dx, dy, scrollX, scrollY), target.Capabilities, origin, withOperation: false);
        var sent = await gateway.SendAsync(target.Slug, NumberedFor(target, message, request.Seq, null), cancellationToken);
        if (sent.IsFailure)
        {
            return PcProblems.FromGateway(sent.Error);
        }

        // O movimento zero é o sinal que a tela repete sozinha com um botão apertado: não é uso.
        if ((dx, dy, scrollX, scrollY) != (0, 0, 0, 0))
        {
            usage.Command(userId, target.AgentId);
        }

        return TypedResults.NoContent();
    }

    /// <summary>
    /// A mensagem com o <c>seq</c> e a <c>epoch</c> do pedido, se o agente declarou o canal direto (<c>pc.rtc.v1</c>): só ele tem o campo no esquema
    /// (fechado) dos comandos de entrada. Sem número no pedido, ou com agente anterior, a mensagem segue como veio.
    /// </summary>
    private static OutboundMessage NumberedFor(ReadyTarget target, OutboundMessage message, int? seq, string? epoch) =>
        (seq is not null || epoch is not null)
        && target.HelloAt is not null
        && target.Capabilities.Contains(PcMessages.RtcCapability, StringComparer.Ordinal)
            ? PcMessages.WithSeq(message, seq, epoch)
            : message;

    private static string? SystemFamily(string? os)
    {
        var name = os?.Split(' ', 2)[0];
        return name?.ToLowerInvariant() switch
        {
            "windows" => "windows",
            "darwin" or "macos" => "macos",
            "linux" => "linux",
            _ => null,
        };
    }

    /// <summary>
    /// O volume que o agente avisou, só enquanto ele está conectado e já mandou o <c>hello</c> desta sessão. O que chegou numa sessão
    /// anterior já foi descartado pelo <see cref="PcVolumeStore"/> (queda ou conexão nova): um agente que voltou e ainda não avisou não tem
    /// leitura de agora, e o nível de antes seria mentira. Nulo sem leitura (ou agente anterior ao volume).
    /// </summary>
    private PcVolumeState? VolumeOf(PcTarget target) => target.Connected && target.HelloAt is not null ? volume.Get(target.Slug) : null;

    /// <summary>
    /// As capacidades opcionais do agente e a permissão de leitura configurada para o app. No PC compartilhado, só as do que a pessoa pode: a
    /// tela esconde o resto sem precisar conhecer os escopos.
    /// </summary>
    private IReadOnlyList<string> OptionalCapabilities(PcTarget target)
    {
        if (target.HelloAt is null)
        {
            return [];
        }

        var capabilities = target.Capabilities.Where(c =>
            c.StartsWith("pc.", StringComparison.Ordinal) && c != PcMessages.Capability && ReachesCapability(target, c));
        return options.Value.PcClipboardRead && !target.IsShared && target.Capabilities.Contains(PcMessages.ClipboardCapability, StringComparer.Ordinal)
            ? [.. capabilities, "pc.clipboard.read.v1"]
            : [.. capabilities];
    }

    private static bool ReachesCapability(PcTarget target, string capability) => capability switch
    {
        PcMessages.FilesCapability or PcMessages.LidCapability or PcUnlockCapability => !target.IsShared,
        PcMessages.ScreenRtcCapability => target.Allows(PcMemberScopes.Screen),
        _ when capability.StartsWith("pc.power.", StringComparison.Ordinal) => target.Allows(PcMemberScopes.Power),
        _ => true,
    };

    private const string PcUnlockCapability = UnlockApproval.UnlockApprovalHandler.Capability;

    /// <summary>
    /// Energia do PC. Desligar e reiniciar devolvem o identificador da contagem aceita (<see cref="PcPowerScheduled"/>); o cancelamento com
    /// <paramref name="countdownId"/> só atinge essa contagem: o agente que declarou <see cref="PcMessages.PowerCancelCapability"/> recebe o
    /// identificador e confere; a um anterior ele só vai (sem o campo) se for a contagem que a API sabe estar correndo lá, e outra volta como
    /// <see cref="PcProblems.CountdownGone"/> sem enviar nada. Sem identificador, o cancelamento de antes. Desligar e reiniciar com <paramref name="forcedCloseWarned"/> falso não vão a um agente
    /// sem a mesma capacidade (ele pode fechar os programas à força): voltam como <see cref="PcProblems.ForcedCloseUnannounced"/>.
    /// <paramref name="delay"/>: o desligamento é agendado para daqui a esse tempo (a mensagem já o leva). Quem recebeu o PC só cancela o que a
    /// própria conta pediu (ver <see cref="OwnCountdownAsync"/>).
    /// </summary>
    public async Task<IResult> PowerAsync(
        Guid userId,
        OutboundMessage message,
        string auditEvent,
        Guid? countdownId,
        ClientInfo client,
        CancellationToken cancellationToken,
        string? requiredCapability = null,
        bool? forcedCloseWarned = null,
        TimeSpan? delay = null)
    {
        if (auditEvent == PairingEvents.PcShutdown || auditEvent == PairingEvents.PcRestart)
        {
            return await RunAsync(
                userId, message, PowerTimeout, auditEvent, client, cancellationToken, requiredCapability,
                onSuccess: (slug, commandId) => TypedResults.Ok(new PcPowerScheduled(
                    commandId, countdowns.ScheduleOf(slug) is { } schedule && schedule.CountdownId == commandId ? schedule.At : null)),
                delay: delay,
                refuse: forcedCloseWarned == false
                    ? (_, capabilities) => capabilities.Contains(PcMessages.PowerCancelCapability, StringComparer.Ordinal)
                        ? null
                        : PcProblems.ForcedCloseUnannounced()
                    : null);
        }

        if (auditEvent != PairingEvents.PcShutdownCancelled)
        {
            return await RunAsync(userId, message, PowerTimeout, auditEvent, client, cancellationToken, requiredCapability);
        }

        var chosen = await ReadyTargetAsync(userId, cancellationToken);
        if (chosen.Failure is not null)
        {
            return chosen.Failure;
        }

        if (chosen.IsShared)
        {
            countdownId = await OwnCountdownAsync(userId, chosen, countdownId, cancellationToken);
            if (countdownId is null)
            {
                return PcProblems.NotShared();
            }
        }

        return await RunAsync(
            userId, message, PowerTimeout, auditEvent, client, cancellationToken, requiredCapability,
            onSuccess: (slug, _) =>
            {
                countdowns.Cancelled(slug, countdownId);
                return TypedResults.NoContent();
            },
            adapt: countdownId is { } id
                ? (capabilities, outbound) => capabilities.Contains(PcMessages.PowerCancelCapability, StringComparer.Ordinal)
                    ? PcMessages.WithCountdown(outbound, id)
                    : outbound
                : null,
            // Um agente anterior cancela às cegas o que estiver contando: só vai a ele o cancelamento da contagem que a API sabe estar
            // correndo lá. Outra (a tela mostrava uma que já acabou) é recusada sem enviar nada, e a viva segue lembrada.
            refuse: countdownId is { } wanted
                ? (slug, capabilities) => capabilities.Contains(PcMessages.PowerCancelCapability, StringComparer.Ordinal)
                    || countdowns.IsLive(slug, wanted)
                        ? null
                        : PcProblems.CountdownGone()
                : null);
    }

    /// <summary>
    /// A contagem que o cancelamento de quem recebeu o PC pode levar; nula quando ele não pode cancelar nada. Com <paramref name="asked"/>, ela
    /// mesma, a não ser que a API saiba que é de outra conta (a que ninguém conhece segue, e quem responde é o PC: é assim que o app pede a
    /// aprovação do celular). Sem ela, a que corre no PC, se foi esta conta que a pediu, ou a que esta conta pediu depois e ficou sem resposta:
    /// o PC pode tê-la aceitado, e confere o identificador.
    /// </summary>
    private async Task<Guid?> OwnCountdownAsync(Guid userId, ReadyTarget target, Guid? asked, CancellationToken cancellationToken)
    {
        // Gravadas antes de o comando sair (ver RunAsync): valem também depois de a API reiniciar.
        var floor = time.GetUtcNow() - PcPowerCountdowns.Lifetime;
        var own = await db.PcMemberShutdowns.AsNoTracking()
            .Where(s => s.AgentId == target.AgentId && s.UserId == userId && s.Due > floor)
            .OrderByDescending(s => s.AskedAt)
            .Select(s => new { s.Id, s.AskedAt, s.AwaitingReply })
            .ToListAsync(cancellationToken);
        var running = countdowns.Running(target.Slug);
        if (asked is { } id)
        {
            var ofAnother = !own.Exists(s => s.Id == id) && (running?.Id == id || countdowns.Peek(target.Slug, id) is not null);
            return ofAnother ? null : id;
        }

        return own.Find(s => s.Id == running?.Id
            || (s.AwaitingReply && (running is not { } other || other.Countdown?.At < s.AskedAt)))?.Id;
    }

    /// <summary>
    /// O que toca agora no PC: pergunta ao agente, que lê a sessão de mídia do Windows e a manda de volta antes de responder; o que ele mandou
    /// sai daqui. Só leitura: sem auditoria, e o título nunca vai para o registro (<c>LogOperation</c> só leva tipo e resultado).
    /// </summary>
    public Task<IResult> NowPlayingAsync(Guid userId, ClientInfo client, CancellationToken cancellationToken) =>
        RunAsync(
            userId,
            PcMessages.MediaQuery(),
            CommandTimeout,
            null,
            client,
            cancellationToken,
            PcMessages.MediaStateCapability,
            isReading: true,
            onSuccess: (slug, _) => TypedResults.Ok(media.Get(slug) ?? new PcNowPlaying("none", string.Empty, string.Empty, string.Empty, time.GetUtcNow())));

    /// <summary>
    /// Lê o texto da área de transferência do PC: pode ser uma senha, então cada leitura fica na trilha (sem o texto), o texto sai uma vez e é
    /// esquecido, e a rota tem o balde das ações raras.
    /// </summary>
    public Task<IResult> ReadClipboardAsync(Guid userId, ClientInfo client, CancellationToken cancellationToken) =>
        !options.Value.PcClipboardRead
            ? Task.FromResult<IResult>(TypedResults.Problem(
                statusCode: StatusCodes.Status403Forbidden,
                title: "A leitura da área de transferência do PC está desativada."))
            : RunAsync(
                userId,
                PcMessages.ClipboardQuery() with { RequestId = Guid.CreateVersion7() },
                CommandTimeout,
                PairingEvents.PcClipboardRead,
                client,
                cancellationToken,
                PcMessages.ClipboardCapability,
                onSuccess: (slug, requestId) => TypedResults.Ok(new PcClipboardText(clipboard.Take(slug, requestId) ?? string.Empty)));

    /// <summary>Troca o texto da área de transferência do PC. O texto nunca vai para o registro nem para a trilha (só o fato de que houve a troca).</summary>
    public Task<IResult> WriteClipboardAsync(Guid userId, string text, ClientInfo client, CancellationToken cancellationToken) =>
        RunAsync(
            userId,
            PcMessages.ClipboardSet(text),
            CommandTimeout,
            PairingEvents.PcClipboardWrite,
            client,
            cancellationToken,
            PcMessages.ClipboardCapability);

    public async Task<IResult> LaunchAsync(
        Guid userId, string appId, ClientInfo client, CancellationToken cancellationToken)
    {
        var target = await ReadyTargetAsync(userId, cancellationToken);
        if (target.Failure is not null)
        {
            return target.Failure;
        }

        // Só abre o que o próprio PC anunciou: um identificador inventado nem chega ao agente.
        if (!apps.Get(target.Slug).Any(a => string.Equals(a.Id, appId, StringComparison.Ordinal)))
        {
            return TypedResults.NotFound();
        }

        return await RunAsync(userId, PcMessages.AppLaunch(appId), CommandTimeout, PairingEvents.PcAppLaunch, client, cancellationToken);
    }

    private async Task<ReadyTarget> ReadyTargetAsync(Guid userId, CancellationToken cancellationToken)
    {
        var target = await resolver.ResolveAsync(userId, cancellationToken);
        if (target is null)
        {
            return new ReadyTarget(Guid.Empty, string.Empty, [], null, false, resolver.Missing());
        }

        return target.Connected
            ? new ReadyTarget(target.AgentId, target.Slug, target.Capabilities, target.HelloAt, target.IsShared, null)
            : new ReadyTarget(target.AgentId, target.Slug, target.Capabilities, target.HelloAt, target.IsShared, RemoteCareProblems.Offline());
    }

    private readonly record struct ReadyTarget(
        Guid AgentId, string Slug, IReadOnlyList<string> Capabilities, DateTimeOffset? HelloAt, bool IsShared, IResult? Failure);
}
