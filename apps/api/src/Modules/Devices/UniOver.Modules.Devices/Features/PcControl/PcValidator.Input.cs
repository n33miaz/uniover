using System.Globalization;
using UniOver.BuildingBlocks.AgentProtocol.Generated;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Os pedidos de mouse, teclado e texto.</summary>
internal static partial class PcValidator
{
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

    /// <summary>O programa que precisa estar na frente, quando vem: um dos que o agente reconhece.</summary>
    private static void CheckTarget(Dictionary<string, string[]> errors, string? target)
    {
        if (target is not null && !PcMessages.Targets.Contains(target))
        {
            errors["target"] = ["Escolha browser, spotify ou vlc."];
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
