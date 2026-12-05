using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore.Migrations.Operations;

namespace UniOver.ArchitectureTests;

/// <summary>
/// Acha, no <c>Up</c> das migrations de um módulo, a restrição (<c>CHECK</c> ou chave estrangeira) recriada de um jeito
/// que confere as linhas existentes com a tabela sob bloqueio exclusivo, que barra até a leitura.
/// Recriar é remover e acrescentar restrição na mesma tabela, na mesma migration.
/// </summary>
internal static partial class MigrationLockRules
{
    public sealed record MigrationSteps(string Id, IReadOnlyList<MigrationOperation> Up);

    private enum ActionKind
    {
        Drop,
        Add,
        Validate,
    }

    /// <param name="Command">Posição da operação no <c>Up</c>: o que está na mesma operação vai no mesmo comando.</param>
    private sealed record ConstraintAction(
        ActionKind Kind,
        string Table,
        string Name,
        int Command,
        bool IfExists = false,
        bool NotValid = false,
        bool SuppressTransaction = false);

    [GeneratedRegex(@"--[^\n]*|/\*.*?\*/", RegexOptions.Singleline)]
    private static partial Regex Comment();

    [GeneratedRegex(
        @"\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?<table>[\w.""]+)(?<actions>[^;]*)",
        RegexOptions.IgnoreCase)]
    private static partial Regex AlterTable();

    [GeneratedRegex(
        @"\b(?:(?<drop>DROP\s+CONSTRAINT)(?<ifExists>\s+IF\s+EXISTS)?\s+(?<name>[\w""]+)"
        + @"|(?<validate>VALIDATE\s+CONSTRAINT)\s+(?<name>[\w""]+)"
        + @"|(?<add>ADD)\s+(?:CONSTRAINT\s+(?<name>[\w""]+)\s+)?(?:CHECK|FOREIGN\s+KEY)\b)",
        RegexOptions.IgnoreCase)]
    private static partial Regex Action();

    [GeneratedRegex(@"\bNOT\s+VALID\b", RegexOptions.IgnoreCase)]
    private static partial Regex NotValidClause();

    /// <summary>Os ids das migrations que quebram a regra. A lista de entrada é a de um módulo só.</summary>
    public static IReadOnlyList<string> Offenders(IEnumerable<MigrationSteps> migrations)
    {
        var ordered = migrations
            .OrderBy(m => m.Id, StringComparer.Ordinal)
            .Select(m => (m.Id, Actions: Read(m.Up)))
            .ToList();

        return ordered
            .Where((migration, index) => Breaks(migration.Actions, ordered.Skip(index + 1).SelectMany(m => m.Actions)))
            .Select(m => m.Id)
            .ToList();
    }

    private static bool Breaks(List<ConstraintAction> actions, IEnumerable<ConstraintAction> later)
    {
        var drops = actions.Where(a => a.Kind == ActionKind.Drop).ToList();
        var recreated = actions.Where(a => a.Kind == ActionKind.Add && drops.Any(d => d.Table == a.Table));

        return recreated.Any(add =>
        {
            if (!add.NotValid)
            {
                return true;
            }

            bool Validates(ConstraintAction a) => a.Kind == ActionKind.Validate && a.Table == add.Table && a.Name == add.Name;

            var here = actions.Where(Validates).ToList();
            if (here.Count == 0)
            {
                return !later.Any(Validates);
            }

            // Na mesma migration, só um comando próprio e fora de transação solta o bloqueio antes de validar. O que veio
            // antes fica gravado sem a linha no histórico se a validação falhar, então o Up precisa poder rodar de novo.
            var separate = here.All(v => v.SuppressTransaction && v.Command > add.Command);
            var repeatable = drops.All(d => d.IfExists)
                && drops.Any(d => d.Table == add.Table && d.Name == add.Name && d.Command <= add.Command);
            return !separate || !repeatable;
        });
    }

    private static List<ConstraintAction> Read(IReadOnlyList<MigrationOperation> operations)
    {
        var actions = new List<ConstraintAction>();
        for (var command = 0; command < operations.Count; command++)
        {
            switch (operations[command])
            {
                case DropCheckConstraintOperation o:
                    actions.Add(new(ActionKind.Drop, Identifier(o.Table), Identifier(o.Name), command));
                    break;
                case DropForeignKeyOperation o:
                    actions.Add(new(ActionKind.Drop, Identifier(o.Table), Identifier(o.Name), command));
                    break;
                case AddCheckConstraintOperation o:
                    actions.Add(new(ActionKind.Add, Identifier(o.Table), Identifier(o.Name), command));
                    break;
                case AddForeignKeyOperation o:
                    actions.Add(new(ActionKind.Add, Identifier(o.Table), Identifier(o.Name), command));
                    break;
                case SqlOperation o:
                    actions.AddRange(ReadSql(o, command));
                    break;
            }
        }

        return actions;
    }

    private static IEnumerable<ConstraintAction> ReadSql(SqlOperation operation, int command)
    {
        foreach (Match statement in AlterTable().Matches(Comment().Replace(operation.Sql, " ")))
        {
            var table = Identifier(statement.Groups["table"].Value);
            var text = statement.Groups["actions"].Value;
            var found = Action().Matches(text);
            for (var i = 0; i < found.Count; i++)
            {
                var match = found[i];
                var kind = match.Groups["drop"].Success ? ActionKind.Drop
                    : match.Groups["validate"].Success ? ActionKind.Validate
                    : ActionKind.Add;
                var end = i + 1 < found.Count ? found[i + 1].Index : text.Length;

                yield return new(
                    kind,
                    table,
                    Identifier(match.Groups["name"].Value),
                    command,
                    match.Groups["ifExists"].Success,
                    NotValidClause().IsMatch(text[match.Index..end]),
                    operation.SuppressTransaction);
            }
        }
    }

    // Sem schema e sem aspas: o SQL escrito à mão e a operação do EF precisam dar o mesmo nome.
    private static string Identifier(string value) => value.Split('.')[^1].Trim('"').ToLowerInvariant();
}
