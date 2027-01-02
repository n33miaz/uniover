using System.Text.Json;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Domain;

/// <summary>
/// Uma TV configurada pelo administrador no app (tabela <c>tvs</c>). Por enquanto existe uma só e ela é a padrão: é o
/// computador (agente) dela que recebe os comandos. A tabela já nasce no formato que várias TVs vão precisar; hoje a
/// regra "exatamente uma padrão" vale por um índice único parcial no banco.
/// </summary>
public sealed class ConfiguredTv
{
    public const int NameMax = 60;
    public const int AgentSlugMax = 40;

    /// <summary>Nome da TV quando quem salvou não escolheu um.</summary>
    public const string DefaultName = "TV";

    // Para o EF Core materializar a linha.
    private ConfiguredTv()
    {
    }

    public Guid Id { get; private set; }

    public string Name { get; private set; } = string.Empty;
    public string? Nickname { get; private set; }
    public string? Brand { get; private set; }
    public string? Model { get; private set; }
    public string StandardName { get; private set; } = DefaultName;

    public const int BrandMax = 40;
    public const int ModelMax = 80;

    /// <summary>The agent contract limits brand and model in code points (JSON Schema), not UTF-16 units.</summary>
    public static string? CleanHardwareLabel(string? raw, int maxLength)
    {
        var text = LabelText.Normalize(raw);
        return text.IsValid && text.Value.Length > 0 && text.Value.EnumerateRunes().Count() <= maxLength ? text.Value : null;
    }

    public void SetHardware(string? brand, string? model, IReadOnlyCollection<string> usedNames)
    {
        if (brand is not null && !string.Equals(Brand, brand, StringComparison.OrdinalIgnoreCase))
        {
            // Another brand is another TV; the first brand only completes a model the agent already reported.
            if (Brand is not null)
            {
                Model = null;
            }

            Brand = brand;
            var candidate = brand;
            for (var suffix = 2; usedNames.Contains(candidate, StringComparer.OrdinalIgnoreCase); suffix++)
            {
                candidate = $"{brand} {suffix}";
            }

            StandardName = candidate;
        }

        Model = model ?? Model;
        Name = Nickname ?? StandardName;
    }

    /// <summary>
    /// O <c>agentId</c> do computador que controla esta TV. Sem chave estrangeira: o agente é do Devices e a validação
    /// contra os pareados (e não revogados) acontece ao salvar, pela porta de contrato. Null when the TV has no PC: only the
    /// app controls it, from the network of the TV.
    /// </summary>
    // Not annotated on purpose: who finds a TV by its PC reads the PC back without a check. Everybody else has to look for null.
#nullable disable annotations
    public string AgentSlug { get; private set; }
#nullable restore annotations

    public const int FamilyMax = 20;
    public const int DeviceHashLength = 64;

    /// <summary>The account of a TV without a PC. Null on a TV with one: there the owner is who paired the PC (ADR 0043).</summary>
    public Guid? OwnerId { get; private set; }

    /// <summary>The kind the app declared (<see cref="ShortcutFamily.Kinds"/>). With a PC, its agent is the one that tells.</summary>
    public string? Family { get; private set; }

    /// <summary>
    /// Opaque hash of the identity of the device, made by the app with the id of the account as the salt: the same TV gives the same
    /// hash on every phone of the account, and an unrelated one in another account. It only suggests that two records are the same TV.
    /// </summary>
    public string? DeviceHash { get; private set; }

    public const int NearbyIdMax = 64;

    /// <summary>
    /// The opaque id, in the searches of the PC, of the TV a person chose for this record. It names the TV in the requests that make a
    /// TV ask something, so that a PC that drives another one refuses them. Null: nobody chose, or which one the PC drives is in doubt.
    /// It follows the PC and not an edit, so it leaves <see cref="UpdatedAt"/> and <see cref="UpdatedBy"/> alone.
    /// </summary>
    public string? NearbyId { get; private set; }

    /// <summary>
    /// The PC that left this TV for another one of the same account (<see cref="Park"/>), and that takes it back by
    /// <see cref="NearbyId"/>. Only on a TV without a PC; null on one that never had a PC.
    /// </summary>
    public string? ParkedOn { get; private set; }

    /// <summary>
    /// Only for a TV without a PC: the last time an app that did not say that it follows a joined record (<see cref="TvJoin"/>)
    /// registered it or received it in a list. That app would forget the TV after a join, and the server never learns which phones
    /// paired it. Null: every app said it.
    /// </summary>
    public DateTimeOffset? ForgettingAppAt { get; private set; }

    /// <summary>
    /// No app that forgets had this TV for longer than <paramref name="wait"/>. A phone away for longer than that with an old copy of
    /// the page pairs the TV again.
    /// </summary>
    public bool MayBeJoined(DateTimeOffset now, TimeSpan wait) => ForgettingAppAt is not { } at || now - at > wait;

    /// <summary>
    /// <see cref="ForgettingAppAt"/> counting only the apps of accounts that do not own the TV. The record is kept for an old app of the
    /// owner, and for nobody else: these still stop a join.
    /// </summary>
    public DateTimeOffset? SharedForgettingAppAt { get; private set; }

    public bool IsForgottenByOthers(DateTimeOffset now, TimeSpan wait) => SharedForgettingAppAt is { } at && now - at <= wait;

    public bool IsDefault { get; private set; }

    /// <summary>Permite encerrar apps de fundo nesta TV; desligado até o dono optar explicitamente.</summary>
    public bool AllowBackgroundAppClosing { get; private set; }

    /// <summary>
    /// Manutenção automática desta TV (hoje só a Samsung a tem): depois de 15 minutos ociosa, fecha apenas apps que a
    /// própria TV prova estarem em segundo plano. Ligada por padrão; quem administra pode desligar por TV.
    /// </summary>
    public bool AutoMaintenanceEnabled { get; private set; } = true;

    /// <summary>Preferências leves, sempre desligadas enquanto o administrador não as confirma nesta TV.</summary>
    public bool FocusModeEnabled { get; private set; }

    public bool ShortAnimationsEnabled { get; private set; }

    /// <summary>
    /// Com o Modo Foco ligado nesta TV, fecha os outros apps em segundo plano enquanto um stream está em primeiro
    /// plano. Só vale com <see cref="FocusModeEnabled"/>; nunca é enviado ao agente com o foco desligado.
    /// </summary>
    public bool FocusClosesBackground { get; private set; }

    /// <summary>
    /// Os apps que ligam o Modo Foco sozinhos nesta TV, em JSON. Nulo é "a lista de fábrica" (<see cref="DefaultFocusPackages"/>),
    /// que é o que o agente já usa sem receber nada: só uma lista que o administrador mudou fica guardada.
    /// </summary>
    public string? FocusPackages { get; private set; }

    /// <summary>Lista fechada de apps escolhidos para a restrição; nunca inclui pacote do sistema por confiança no cliente.</summary>
    public string RestrictedBackgroundPackages { get; private set; } = "[]";

    /// <summary>
    /// A TV não reconhece mais o UniOver (permissão revogada ou vencida) e o agente parou de tentar, sem pedir de novo em
    /// silêncio. Quem muda é o agente (<c>tv.permission.v1</c>), nunca uma conta; por isso não mexe em
    /// <see cref="UpdatedAt"/> nem em <see cref="UpdatedBy"/>. Só a TV Samsung usa; nas demais fica sempre falso.
    /// </summary>
    public bool PermissionNeeded { get; private set; }

    /// <summary>Quando o agente avisou a última mudança da permissão (nulo: nunca avisou).</summary>
    public DateTimeOffset? PermissionChangedAt { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    /// <summary>A conta que salvou por último (só o id: a conta é do Identity).</summary>
    public Guid UpdatedBy { get; private set; }

    public static ConfiguredTv CreateDefault(string? name, string agentSlug, Guid updatedBy, DateTimeOffset now)
        => Create(name, agentSlug, isDefault: true, updatedBy, now);

    /// <summary>Cria uma TV adicional. O agente é único no módulo para que estado e mensagens tenham um único destino.</summary>
    public static ConfiguredTv Create(string? name, string agentSlug, bool isDefault, Guid updatedBy, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(agentSlug);
        var cleanName = NormalizeName(name);

        return new ConfiguredTv
        {
            Id = IdGenerator.NewId(),
            Name = cleanName.Length == 0 ? DefaultName : cleanName,
            Nickname = cleanName.Length == 0 ? null : cleanName,
            AgentSlug = agentSlug,
            IsDefault = isDefault,
            CreatedAt = now,
            UpdatedAt = now,
            UpdatedBy = updatedBy,
        };
    }

    /// <summary>A TV registered by the app, with no PC. It is never the installation-wide default, which follows a PC.</summary>
    public static ConfiguredTv CreateWithoutPc(string name, string family, string deviceHash, Guid ownerId, DateTimeOffset now, bool phonesFollow = false)
    {
        var cleanName = NormalizeName(name);
        ArgumentException.ThrowIfNullOrWhiteSpace(cleanName);
        ArgumentException.ThrowIfNullOrWhiteSpace(family);
        ArgumentException.ThrowIfNullOrWhiteSpace(deviceHash);

        return new ConfiguredTv
        {
            Id = IdGenerator.NewId(),
            Name = cleanName,
            Nickname = cleanName,
            OwnerId = ownerId,
            Family = family,
            DeviceHash = deviceHash,
            ForgettingAppAt = phonesFollow ? null : now,
            CreatedAt = now,
            UpdatedAt = now,
            UpdatedBy = ownerId,
        };
    }

    /// <summary>The owner confirmed that the record without a PC is this same TV: the hash of the device now finds this one.</summary>
    public void TakeDeviceOf(ConfiguredTv withoutPc, Guid updatedBy, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(withoutPc);
        Family = withoutPc.Family;
        DeviceHash = withoutPc.DeviceHash;
        UpdatedAt = now;
        UpdatedBy = updatedBy;
    }

    /// <summary>The owner chose the name of the other record of this TV.</summary>
    public void TakeNameOf(ConfiguredTv other)
    {
        ArgumentNullException.ThrowIfNull(other);
        Nickname = other.Name;
        Name = other.Name;
    }

    /// <summary>Takes over as the installation-wide default when the TV that was it is deleted.</summary>
    public void BecomeDefault() => IsDefault = true;

    /// <summary>
    /// Passa o controle desta TV para outro computador. Devolve <c>false</c> (e não muda nada, nem a data) quando o
    /// computador e o nome já eram esses. Nome nulo mantém o atual. A TV without a PC is only renamed while <paramref name="agentSlug"/>
    /// is null; here a TV never loses the PC it has: only <see cref="Park"/> does that.
    /// </summary>
    public bool Rebind(string? agentSlug, string? name, Guid updatedBy, DateTimeOffset now)
    {
        if (agentSlug is not null || AgentSlug is not null)
        {
            ArgumentException.ThrowIfNullOrWhiteSpace(agentSlug);
        }

        var cleanName = NormalizeName(name);
        var nickname = name is null ? Nickname : cleanName.Length == 0 ? null : cleanName;
        if (string.Equals(AgentSlug, agentSlug, StringComparison.Ordinal) && string.Equals(Nickname, nickname, StringComparison.Ordinal))
        {
            return false;
        }

        if (!string.Equals(AgentSlug, agentSlug, StringComparison.Ordinal))
        {
            // Brand and model are what the former computer observed; the new one reports its own TV.
            Brand = null;
            Model = null;
            StandardName = DefaultName;
            if (AgentSlug is not null)
            {
                // The same goes for the device. The first PC of a TV is given to the TV the app registered.
                Family = null;
                DeviceHash = null;
            }

            OwnerId = null;
            NearbyId = null;
            ParkedOn = null;
            ForgetPermission();
        }

        AgentSlug = agentSlug;
        Nickname = nickname;
        Name = nickname ?? StandardName;
        UpdatedAt = now;
        UpdatedBy = updatedBy;
        return true;
    }

    /// <summary>The PC goes to another TV. This one stays with the account, and remembers how the PC finds it.</summary>
    public void Park(string? kind, Guid ownerId, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(AgentSlug);
        ParkedOn = AgentSlug;
        AgentSlug = null;
        ForgetPermission();
        OwnerId = ownerId;
        Family = kind ?? Family;
        UpdatedAt = now;
        UpdatedBy = ownerId;
    }

    /// <summary>A PC takes this TV, which had none. It is the same TV, so what is known of it stays, unlike in <see cref="Rebind"/>.</summary>
    /// <param name="nearbyId">Null only when the PC takes back a TV whose id nobody knew.</param>
    public void TakePc(string agentSlug, string? nearbyId, Guid updatedBy, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(agentSlug);
        if (nearbyId is not null)
        {
            ArgumentException.ThrowIfNullOrWhiteSpace(nearbyId);
        }

        if (AgentSlug is not null)
        {
            throw new InvalidOperationException("The TV already has a PC.");
        }

        AgentSlug = agentSlug;
        NearbyId = nearbyId;
        ParkedOn = null;
        ForgetPermission();
        OwnerId = null;
        UpdatedAt = now;
        UpdatedBy = updatedBy;
    }

    /// <summary>
    /// Anota o que o agente disse sobre a permissão da TV. Devolve <c>false</c> (sem mexer em nada, nem na data) quando o
    /// estado já era esse: o agente repete o aviso a cada conexão e isso não pode virar escrita no banco.
    /// </summary>
    public bool SetPermissionNeeded(bool needed, DateTimeOffset at)
    {
        if (PermissionNeeded == needed)
        {
            return false;
        }

        PermissionNeeded = needed;
        PermissionChangedAt = at;
        return true;
    }

    /// <summary>The need is of one PC on this TV: it ends when that PC leaves, and the one that arrives tells its own.</summary>
    private void ForgetPermission()
    {
        PermissionNeeded = false;
        PermissionChangedAt = null;
    }

    /// <summary>
    /// Liga ou desliga o fechamento de apps em segundo plano desta TV. Devolve <c>false</c> (sem mexer em nada) quando
    /// já estava assim. Nasce desligado: só quem administra as TVs liga, e cada mudança fica na trilha.
    /// </summary>
    public bool SetBackgroundAppClosing(bool allow, Guid updatedBy, DateTimeOffset now)
    {
        if (AllowBackgroundAppClosing == allow)
        {
            return false;
        }

        AllowBackgroundAppClosing = allow;
        UpdatedAt = now;
        UpdatedBy = updatedBy;
        return true;
    }

    /// <summary>Liga ou desliga a manutenção automática desta TV; <c>false</c> (sem mexer em nada) se já estava assim.</summary>
    public bool SetAutoMaintenance(bool enabled, Guid updatedBy, DateTimeOffset now)
    {
        if (AutoMaintenanceEnabled == enabled)
        {
            return false;
        }

        AutoMaintenanceEnabled = enabled;
        UpdatedAt = now;
        UpdatedBy = updatedBy;
        return true;
    }

    public bool SetLightSettings(bool? focusModeEnabled, bool? shortAnimationsEnabled,
        IReadOnlyList<string>? restrictedPackages, Guid updatedBy, DateTimeOffset now, bool? focusClosesBackground = null)
    {
        var packages = restrictedPackages is null ? RestrictedBackgroundPackages : JsonSerializer.Serialize(
            restrictedPackages.Where(CanRestrictInBackground).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal));
        var focus = focusModeEnabled ?? FocusModeEnabled;
        var animations = shortAnimationsEnabled ?? ShortAnimationsEnabled;
        var closes = focusClosesBackground ?? FocusClosesBackground;
        if (focus == FocusModeEnabled && animations == ShortAnimationsEnabled && packages == RestrictedBackgroundPackages
            && closes == FocusClosesBackground)
            return false;
        FocusModeEnabled = focus;
        FocusClosesBackground = closes;
        ShortAnimationsEnabled = animations;
        RestrictedBackgroundPackages = packages;
        UpdatedAt = now;
        UpdatedBy = updatedBy;
        return true;
    }

    /// <summary>
    /// Troca o catálogo do Modo Foco desta TV. A lista é guardada ordenada e sem repetição; igual à de fábrica ela volta a ser
    /// "nada guardado", e assim "voltar ao padrão" é só salvar a lista de fábrica. Devolve `false` (sem mexer em nada) quando
    /// o catálogo efetivo já era esse. Lista vazia é válida: a detecção automática fica sem apps (o interruptor manual segue).
    /// </summary>
    public bool SetFocusCatalog(IReadOnlyList<string> packages, Guid updatedBy, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(packages);
        var wanted = packages.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
        var stored = wanted.SequenceEqual(DefaultFocusPackages.Order(StringComparer.Ordinal), StringComparer.Ordinal)
            ? null
            : JsonSerializer.Serialize(wanted);
        if (string.Equals(stored, FocusPackages, StringComparison.Ordinal))
        {
            return false;
        }

        FocusPackages = stored;
        UpdatedAt = now;
        UpdatedBy = updatedBy;
        return true;
    }

    /// <summary>O catálogo do Modo Foco que vale nesta TV: o guardado ou, sem nada guardado, o de fábrica.</summary>
    public IReadOnlyList<string> FocusCatalog()
    {
        if (FocusPackages is null)
        {
            return DefaultFocusPackages;
        }

        try { return JsonSerializer.Deserialize<string[]>(FocusPackages) ?? DefaultFocusPackages; }
        catch (JsonException) { return DefaultFocusPackages; }
    }

    /// <summary>Quantos apps cabem no catálogo do Modo Foco; o agente recusa mais que isso e a coluna tem tamanho fixo.</summary>
    public const int FocusPackagesMax = 50;

    private const int FocusPackagesJsonMax = 4000;

    /// <summary>
    /// Os apps de vídeo que o agente já reconhece de fábrica. É a mesma lista de <c>VIDEO_PACKAGES</c> no agente (um teste do
    /// agente confere os dois lados): agente antigo, que não recebe catálogo, segue com ela.
    /// </summary>
    public static IReadOnlyList<string> DefaultFocusPackages { get; } =
    [
        "com.amazon.amazonvideo.livingroom", "com.apple.atve.androidtv.appletv", "com.cbs.ott", "com.cnvs.apptv",
        "com.crunchyroll.crunchyroid", "com.disney.disneyplus", "com.globo.globotv", "com.google.android.youtube.tv",
        "com.netflix.ninja", "com.plexapp.android", "com.wbd.stream", "org.videolan.vlc", "org.xbmc.kodi",
        "tv.pluto.android", "tv.twitch.android.app",
    ];

    /// <summary>
    /// O pacote pode ser um app de catálogo: forma plausível e nada de peça do sistema, do lançador ou do teclado. Não usa a
    /// regra do "remote" da restrição: um app de vídeo pode ter esse trecho no nome sem ser o controle remoto.
    /// </summary>
    public static bool CanBeFocusApp(string package) =>
        package.Length is > 2 and <= 255
        && System.Text.RegularExpressions.Regex.IsMatch(package, "^[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+$")
        && !BackgroundBlocked.Contains(package)
        && !BackgroundBlockedPrefixes.Any(prefix => package.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));

    /// <summary>A lista é aceitável? Nula (não veio) é. Recusa item nulo, formato ou app protegido, repetição e tamanho demais.</summary>
    public static bool IsValidFocusPackages(IReadOnlyList<string?>? packages) =>
        packages is null
        || (packages.Count <= FocusPackagesMax
            && packages.All(package => package is not null && CanBeFocusApp(package))
            && packages.Distinct(StringComparer.Ordinal).Count() == packages.Count
            && JsonSerializer.Serialize(packages).Length <= FocusPackagesJsonMax);

    public IReadOnlyList<string> BackgroundPackages()
    {
        try { return JsonSerializer.Deserialize<string[]>(RestrictedBackgroundPackages) ?? []; }
        catch (JsonException) { return []; }
    }

    /// <summary>Quantos apps cabem na restrição; o agente recusa mais que isso e a coluna tem tamanho fixo.</summary>
    public const int RestrictedPackagesMax = 100;

    private const int RestrictedPackagesJsonMax = 4000;

    // O que nunca se restringe: sistema, Configurações, serviços do Google, Play Store, o serviço do controle remoto
    // e o lançador. O agente repete a regra e ainda lê da TV a tela inicial, o teclado e a acessibilidade em uso.
    private static readonly HashSet<string> BackgroundBlocked = new(StringComparer.Ordinal)
    {
        "android", "com.android.systemui", "com.android.tv.settings", "com.android.settings",
        "com.google.android.gms", "com.google.android.gsf", "com.google.android.tv.remote.service",
        "com.google.android.tvrecommendations", "com.android.vending", "com.android.tvlauncher",
        "com.google.android.tvlauncher", "com.google.android.apps.tv.launcherx", "com.google.android.leanbacklauncher",
        "com.google.android.inputmethod.latin", "com.google.android.marvin.talkback", "com.android.packageinstaller",
        "com.google.android.packageinstaller", "com.google.android.permissioncontroller",
    };

    private static readonly string[] BackgroundBlockedPrefixes =
        ["com.tcl.", "com.mediatek.", "com.droidlogic.", "com.android.providers.", "com.android.inputmethod."];

    /// <summary>O pacote tem forma plausível e não é peça do sistema, do lançador, do teclado nem do controle remoto.</summary>
    public static bool CanRestrictInBackground(string package) =>
        package.Length is > 2 and <= 255
        && System.Text.RegularExpressions.Regex.IsMatch(package, "^[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+$")
        && !BackgroundBlocked.Contains(package)
        && !BackgroundBlockedPrefixes.Any(prefix => package.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        && !package.Contains("remote", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// A lista é aceitável? Nula (não veio) é. Recusa item nulo, formato inválido, tamanho acima do que o agente e a
    /// coluna aguentam, repetição e pacote protegido (sistema, lançador, teclado, controle remoto).
    /// </summary>
    public static bool IsValidRestrictedPackages(IReadOnlyList<string?>? packages) =>
        packages is null
        || (packages.Count <= RestrictedPackagesMax
            && packages.All(package => package is not null && CanRestrictInBackground(package))
            && packages.Distinct(StringComparer.Ordinal).Count() == packages.Count
            && JsonSerializer.Serialize(packages).Length <= RestrictedPackagesJsonMax);

    /// <summary>
    /// O nome como é guardado e comparado: normalizado (<see cref="LabelText"/>), para dois nomes que só diferem em espaços
    /// ou em caracteres invisíveis nem chegarem a existir. Vazio quando não há nome. A API já recusou com 400 o nome com
    /// caractere de controle ou invisível; por outro caminho isso falha em vez de gravar.
    /// </summary>
    private static string NormalizeName(string? name)
    {
        var text = LabelText.Normalize(name);
        return text.IsValid
            ? text.Value
            : throw new ArgumentException("O nome tem caracteres de controle ou invisíveis.", nameof(name));
    }
}
