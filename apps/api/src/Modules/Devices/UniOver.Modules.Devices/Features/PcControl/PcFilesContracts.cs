using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Uma pasta do PC como o app a nomeia: a raiz publicada em <c>roots</c> e os nomes abaixo dela. Nunca é um caminho do sistema.</summary>
internal sealed record PcFilesFolderRequest(string? Root, string?[]? Path);

internal sealed record PcFilesListRequest(PcFilesFolderRequest? Folder, string? Order = null, string? Cursor = null);

/// <summary>
/// Uma mudança: <c>folder</c> cria <c>NewName</c>; <c>rename</c> troca o nome do único item de <c>Names</c>; <c>move</c> e <c>copy</c> levam
/// <c>Names</c> para <c>To</c>; <c>recycle</c> manda para a Lixeira. <c>ChangeId</c> é criado pelo app e serve para cancelar.
/// </summary>
internal sealed record PcFilesChangeRequest(
    Guid? ChangeId,
    string? Kind,
    PcFilesFolderRequest? Folder,
    string?[]? Names = null,
    string? NewName = null,
    PcFilesFolderRequest? To = null,
    string? Conflict = null);

/// <summary>Começa ou, com o mesmo <c>TransferId</c>, retoma o envio de um arquivo ao PC.</summary>
internal sealed record PcFilesPutRequest(
    Guid? TransferId,
    PcFilesFolderRequest? Folder,
    string? Name,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] long? Size,
    string? Conflict = null);

/// <summary>Começa ou retoma a busca de um arquivo do PC; <c>Offset</c> é quanto o app já tem conferido.</summary>
internal sealed record PcFilesGetRequest(
    Guid? TransferId,
    PcFilesFolderRequest? Folder,
    string? Name,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] long? Offset);

/// <summary><c>TargetId</c>: o <c>TransferId</c> ou o <c>ChangeId</c> do que está em andamento.</summary>
internal sealed record PcFilesCancelRequest(Guid? TargetId);

internal sealed record PcFilesRoot(string Id, string Label);

internal sealed record PcFilesRoots(IReadOnlyList<PcFilesRoot> Roots, DateTimeOffset At);

internal sealed record PcFilesFolder(string Root, IReadOnlyList<string> Path);

/// <summary><c>Kind</c> é <c>file</c> ou <c>folder</c>; <c>OnPc</c> falso é o item que só está na nuvem e não pode ser buscado.</summary>
internal sealed record PcFilesItem(string Name, string Kind, long Size, DateTimeOffset ModifiedAt, bool OnPc);

/// <summary>Uma página de uma pasta; <c>Cursor</c> só vem quando há mais.</summary>
internal sealed record PcFilesPage(PcFilesFolder Folder, IReadOnlyList<PcFilesItem> Items, DateTimeOffset At, string? Cursor = null);

/// <summary><c>Offset</c>: o que já está guardado e conferido no PC. Igual ao tamanho, o arquivo já tem o nome final.</summary>
internal sealed record PcFilesPutReady(Guid TransferId, long Offset);

/// <summary><c>Offset</c>: de onde o PC vai mandar; 0 quando o arquivo mudou, e o app descarta o que tinha.</summary>
internal sealed record PcFilesGetReady(Guid TransferId, long Size, long Offset);

/// <summary>
/// Se os arquivos estão ativos no PC (<c>on</c> ou <c>off</c>). <c>Since</c>: desde quando valem para todos os aparelhos da conta; sem ele, cada
/// aparelho novo ainda é perguntado no PC.
/// </summary>
internal sealed record PcFilesAccess(string State, DateTimeOffset? Since = null);

/// <summary>
/// Os limites do contrato <c>pc.files.*</c>: o que a API deixaria passar e o contrato recusar viraria 500 em vez de 400. Nenhum erro repete o
/// valor recebido. As regras que dependem do PC (o tamanho do caminho inteiro, os links, o que é oculto) são do agente.
/// </summary>
internal static partial class PcFilesValidator
{
    public const int MaxNameUnits = 255;
    public const int MaxPathDepth = 120;
    public const int MaxRootLength = 40;
    public const int MaxNames = 100;
    public const int MaxCursorLength = 200;

    /// <summary>O maior inteiro exato em JavaScript, o teto do esquema; o limite de verdade é o ajuste do agente.</summary>
    public const long MaxBytes = 9_007_199_254_740_991;

    private const string NameError = "Use um nome de arquivo ou pasta que o Windows aceite.";

    /// <summary>O mesmo padrão de <c>fileName</c> em <c>envelope.schema.json</c>: o que casa com ele não é nome.</summary>
    [GeneratedRegex(
        """[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]|[. ]\z|^([cC][oO][nN]([iI][nN][$]|[oO][uU][tT][$])?|[pP][rR][nN]|[aA][uU][xX]|[nN][uU][lL]|([cC][oO][mM]|[lL][pP][tT])[0-9¹²³]) *([.]|\z)""",
        RegexOptions.CultureInvariant,
        matchTimeoutMilliseconds: 200)]
    private static partial Regex RefusedName();

    [GeneratedRegex(@"^[a-z0-9-]+\z", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex Root();

    [GeneratedRegex(@"^[A-Za-z0-9_-]+\z", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex Cursor();

    public static Dictionary<string, string[]> List(PcFilesListRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckFolder(errors, "folder", request?.Folder);
        if (request?.Order is not (null or "name" or "recent"))
        {
            errors["order"] = ["Escolha name ou recent."];
        }

        if (request?.Cursor is { } cursor && (cursor.Length > MaxCursorLength || !Cursor().IsMatch(cursor)))
        {
            errors["cursor"] = ["Use a continuação da página anterior."];
        }

        return errors;
    }

    public static Dictionary<string, string[]> Change(PcFilesChangeRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckId(errors, "changeId", request?.ChangeId);
        CheckFolder(errors, "folder", request?.Folder);
        var kind = request?.Kind;
        if (kind is not ("folder" or "rename" or "move" or "copy" or "recycle"))
        {
            errors["kind"] = ["Escolha folder, rename, move, copy ou recycle."];
            return errors;
        }

        // Cada campo só vale no tipo que o usa: o contrato é fechado, e um campo sobrando seria um pedido que a pessoa não fez.
        var relocates = kind is "move" or "copy";
        CheckNames(errors, request!.Names, kind switch { "folder" => 0, "rename" => 1, _ => MaxNames });
        if (kind is "folder" or "rename")
        {
            CheckName(errors, "newName", request.NewName);
        }
        else if (request.NewName is not null)
        {
            errors["newName"] = ["Só vale ao criar ou renomear."];
        }

        if (relocates)
        {
            CheckFolder(errors, "to", request.To);
            CheckConflict(errors, request.Conflict);
        }
        else
        {
            if (request.To is not null)
            {
                errors["to"] = ["Só vale ao mover ou copiar."];
            }

            if (request.Conflict is not null)
            {
                errors["conflict"] = ["Só vale ao mover ou copiar."];
            }
        }

        return errors;
    }

    public static Dictionary<string, string[]> Put(PcFilesPutRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckId(errors, "transferId", request?.TransferId);
        CheckFolder(errors, "folder", request?.Folder);
        CheckName(errors, "name", request?.Name);
        CheckBytes(errors, "size", request?.Size);
        CheckConflict(errors, request?.Conflict);
        return errors;
    }

    public static Dictionary<string, string[]> Get(PcFilesGetRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckId(errors, "transferId", request?.TransferId);
        CheckFolder(errors, "folder", request?.Folder);
        CheckName(errors, "name", request?.Name);
        CheckBytes(errors, "offset", request?.Offset);
        return errors;
    }

    public static Dictionary<string, string[]> Cancel(PcFilesCancelRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckId(errors, "targetId", request?.TargetId);
        return errors;
    }

    internal static bool IsName(string? name) => name is { Length: > 0 and <= MaxNameUnits } && !RefusedName().IsMatch(name);

    private static void CheckId(Dictionary<string, string[]> errors, string field, Guid? id)
    {
        if (id is null || id == Guid.Empty)
        {
            errors[field] = ["Informe o identificador."];
        }
    }

    private static void CheckName(Dictionary<string, string[]> errors, string field, string? name)
    {
        if (!IsName(name))
        {
            errors[field] = [NameError];
        }
    }

    private static void CheckNames(Dictionary<string, string[]> errors, string?[]? names, int max)
    {
        if (max == 0)
        {
            if (names is not null)
            {
                errors["names"] = ["Não vale ao criar uma pasta."];
            }
        }
        else if (names is null || names.Length == 0 || names.Length > max
            || names.Distinct(StringComparer.Ordinal).Count() != names.Length)
        {
            errors["names"] = [max == 1 ? "Informe um item." : $"Informe de 1 a {max} itens, sem repetir."];
        }
        else if (!names.All(IsName))
        {
            errors["names"] = [NameError];
        }
    }

    private static void CheckFolder(Dictionary<string, string[]> errors, string field, PcFilesFolderRequest? folder)
    {
        if (folder?.Root is not { Length: > 0 and <= MaxRootLength } root || !Root().IsMatch(root)
            || folder.Path is not { Length: <= MaxPathDepth } path || !path.All(IsName))
        {
            errors[field] = ["Informe uma pasta das raízes do PC."];
        }
    }

    private static void CheckBytes(Dictionary<string, string[]> errors, string field, long? bytes)
    {
        if (bytes is not (>= 0 and <= MaxBytes))
        {
            errors[field] = ["Informe uma quantidade de bytes."];
        }
    }

    private static void CheckConflict(Dictionary<string, string[]> errors, string? conflict)
    {
        if (conflict is not (null or "rename" or "replace" or "refuse"))
        {
            errors["conflict"] = ["Escolha rename, replace ou refuse."];
        }
    }
}
