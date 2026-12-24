using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>As entradas do controle do PC: mouse, teclas, texto, mídia, zoom e volume.</summary>
internal static partial class PcControlEndpoints
{
    private static async Task<IResult> PointerAsync(
        PcPointerRequest? request, ICurrentUser current, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Pointer(request);
        return errors.Count > 0
            ? ProblemDetailsExtensions.ValidationProblem(errors)
            : await handler.PointerAsync(userId, request!, cancellationToken);
    }

    private static async Task<IResult> ClickAsync(
        PcClickRequest? request, ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Click(request);
        if (errors.Count > 0)
        {
            return ProblemDetailsExtensions.ValidationProblem(errors);
        }

        // A v1 sempre que o pedido cabe nela; a v2 só com modificador ou intervalo, e só para o agente que a declarou.
        return await handler.RunAsync(
            userId,
            PcMessages.ClickFor(request!),
            PcControlHandler.CommandTimeout,
            null,
            ClientInfo.From(http),
            cancellationToken,
            PcMessages.ClickFitsV1(request!) ? null : PcMessages.ClickV2Capability,
            request!.Seq,
            request.Epoch);
    }

    private static async Task<IResult> KeyAsync(
        PcKeyRequest? request,
        ICurrentUser current,
        HttpContext http,
        PcControlHandler handler,
        PcKeyBudget budget,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Key(request);
        if (errors.Count > 0)
        {
            return ProblemDetailsExtensions.ValidationProblem(errors);
        }

        // Cada repetição é um aperto: o limite de pedidos do `pc-input` conta um por pedido. Soltar não paga.
        var isUp = request!.Action is not null && PcMessages.KeyActions[request.Action] == PcKeyV2BodyAction.Up;
        var cost = isUp ? 0 : Math.Max(1, request.Repeat ?? 1);
        if (cost > 0 && !budget.TryTake(userId, cost))
        {
            return PcProblems.KeyBudgetExceeded();
        }

        // A v1 sempre que o pedido cabe nela; a v2 só para o que ela diz, e só para o agente que a declarou.
        var result = await handler.RunAsync(
            userId,
            PcMessages.KeyFor(request!),
            PcControlHandler.CommandTimeout,
            null,
            ClientInfo.From(http),
            cancellationToken,
            PcMessages.KeyFitsV1(request!) ? null : PcMessages.KeyV2Capability,
            request!.Seq,
            request.Epoch,
            request.Target);

        // O teto conta o que saiu: sem PC (409) ou sem sessão para entregar (503), nada foi enviado e o gasto volta.
        if (cost > 0 && result is IStatusCodeHttpResult { StatusCode: StatusCodes.Status409Conflict or StatusCodes.Status503ServiceUnavailable })
        {
            budget.Refund(userId, cost);
        }

        return result;
    }

    private static async Task<IResult> KeyReleaseAsync(
        PcKeyReleaseRequest? request, ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.KeyRelease(request);
        return errors.Count > 0
            ? ProblemDetailsExtensions.ValidationProblem(errors)
            : await handler.RunAsync(
                userId,
                PcMessages.KeyFor(new PcKeyRequest(request!.Key, null, null, "UP")),
                PcControlHandler.CommandTimeout,
                null,
                ClientInfo.From(http),
                cancellationToken,
                PcMessages.KeyV2Capability,
                request.Seq,
                request.Epoch);
    }

    private static async Task<IResult> TextAsync(
        PcTextRequest? request,
        ICurrentUser current,
        HttpContext http,
        PcControlHandler handler,
        PcKeyBudget budget,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Text(request);
        if (errors.Count > 0)
        {
            return ProblemDetailsExtensions.ValidationProblem(errors);
        }

        // Cada Backspace e a tecla do fim são apertos: contam no mesmo teto das teclas (o texto puro, como sempre, não paga).
        var cost = PcMessages.TextPresses(request!);
        if (cost > 0 && !budget.TryTake(userId, cost))
        {
            return PcProblems.KeyBudgetExceeded();
        }

        // A v1 para o texto puro; a v2 só com apagar ou tecla no fim; a v3 só com quebra de linha ou tabulação no texto. Cada
        // uma só para o agente que a declarou.
        var result = await handler.RunAsync(
            userId,
            PcMessages.TextFor(request!),
            PcControlHandler.CommandTimeout,
            null,
            ClientInfo.From(http),
            cancellationToken,
            PcMessages.TextCapability(request!),
            request!.Seq,
            request.Epoch,
            request.Target);

        // O teto conta o que saiu: sem PC (409) ou sem sessão para entregar (503), nada foi enviado e o gasto volta.
        if (cost > 0 && result is IStatusCodeHttpResult { StatusCode: StatusCodes.Status409Conflict or StatusCodes.Status503ServiceUnavailable })
        {
            budget.Refund(userId, cost);
        }

        return result;
    }

    private static async Task<IResult> MediaAsync(
        PcMediaRequest? request, ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Media(request);
        return errors.Count > 0
            ? ProblemDetailsExtensions.ValidationProblem(errors)
            : await handler.RunAsync(
                userId,
                PcMessages.Media(PcMessages.MediaActions[request!.Action!], request.Steps ?? 1),
                PcControlHandler.CommandTimeout,
                null,
                ClientInfo.From(http),
                cancellationToken,
                seq: request.Seq,
                epoch: request.Epoch);
    }

    private static async Task<IResult> ZoomAsync(
        PcZoomRequest? request, ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Zoom(request);
        // Mensagem nova, sem v1: só o agente que declarou a capacidade a recebe (409 pc-key-unsupported para os outros).
        return errors.Count > 0
            ? ProblemDetailsExtensions.ValidationProblem(errors)
            : await handler.RunAsync(
                userId,
                PcMessages.Zoom(request!.Steps!.Value),
                PcControlHandler.CommandTimeout,
                null,
                ClientInfo.From(http),
                cancellationToken,
                PcMessages.ZoomCapability,
                request.Seq,
                request.Epoch);
    }

    private static async Task<IResult> VolumeAsync(
        PcVolumeRequest? request, ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Volume(request);
        return errors.Count > 0
            ? ProblemDetailsExtensions.ValidationProblem(errors)
            : await handler.RunAsync(
                userId,
                PcMessages.Volume(request!.Level, request.Muted),
                PcControlHandler.CommandTimeout,
                null,
                ClientInfo.From(http),
                cancellationToken,
                PcMessages.VolumeCapability,
                request.Seq,
                request.Epoch);
    }
}
