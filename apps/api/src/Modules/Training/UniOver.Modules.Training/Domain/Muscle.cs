namespace UniOver.Modules.Training.Domain;

/// <summary>
/// Músculos do catálogo: conjunto fechado, com ids estáveis (snake_case) que a API e o PWA compartilham. A lista segue
/// os valores que a fonte do catálogo usa; o rótulo em português é texto de tela e mora no PWA.
/// </summary>
public static class Muscle
{
    public const string Abdominals = "abdominals";
    public const string Abductors = "abductors";
    public const string Adductors = "adductors";
    public const string Biceps = "biceps";
    public const string Calves = "calves";
    public const string Chest = "chest";
    public const string Forearms = "forearms";
    public const string Glutes = "glutes";
    public const string Hamstrings = "hamstrings";
    public const string Lats = "lats";
    public const string LowerBack = "lower_back";
    public const string MiddleBack = "middle_back";
    public const string Neck = "neck";
    public const string Quadriceps = "quadriceps";
    public const string Shoulders = "shoulders";
    public const string Traps = "traps";
    public const string Triceps = "triceps";

    public static IReadOnlyList<string> All { get; } =
    [
        Abdominals, Abductors, Adductors, Biceps, Calves, Chest, Forearms, Glutes, Hamstrings,
        Lats, LowerBack, MiddleBack, Neck, Quadriceps, Shoulders, Traps, Triceps,
    ];

    public static bool IsValid(string? id) => id is not null && All.Contains(id, StringComparer.Ordinal);
}
