using UniOver.BuildingBlocks.Web;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// Uma conta. A do dono nasce só pelo seed da partida; a de convidado só pelo aceite de um convite do dono. Não há
/// cadastro aberto.
/// </summary>
public sealed class User
{
    // Para o EF Core materializar a linha.
    private User()
    {
    }

    public Guid Id { get; private set; }

    /// <summary>Já normalizado (<see cref="EmailRules.Normalize"/>).</summary>
    public string Email { get; private set; } = string.Empty;

    public string DisplayName { get; private set; } = string.Empty;

    public string PasswordHash { get; private set; } = string.Empty;

    public DateTimeOffset CreatedAt { get; private set; }

    public int FailedLoginCount { get; private set; }

    public DateTimeOffset? LockoutUntil { get; private set; }

    public DateTimeOffset? LastFailedAt { get; private set; }

    /// <summary><c>owner</c> ou <c>guest</c> (<see cref="AccountRoles"/>). A linha que já existia antes dos convidados é a do dono.</summary>
    public string Role { get; private set; } = AccountRoles.Owner;

    /// <summary>Quando a conta foi revogada (só convidado). Conta revogada não entra nem renova a sessão.</summary>
    public DateTimeOffset? DisabledAt { get; private set; }

    public bool IsDisabled => DisabledAt is not null;

    /// <summary>
    /// Quando o dono pausou a conta (só convidado). Diferente da revogação, a pausa é reversível: a conta e as
    /// permissões ficam como estão, mas ela não entra, não renova a sessão e não age enquanto durar.
    /// </summary>
    public DateTimeOffset? PausedAt { get; private set; }

    public bool IsPaused => PausedAt is not null;

    /// <summary>Conta que não pode entrar nem agir agora: revogada ou pausada.</summary>
    public bool IsBlocked => DisabledAt is not null || PausedAt is not null;

    /// <summary>
    /// Quando a própria pessoa escolheu o nome (<see cref="DisplayNameRules"/>). Nulo = nunca escolheu: o nome é o que veio
    /// do seed ou do convite, e o app pergunta no próximo acesso.
    /// </summary>
    public DateTimeOffset? DisplayNameConfirmedAt { get; private set; }

    /// <summary>
    /// Conta que já existia antes de o acesso a um módulo passar a ser concedido conta a conta. Um módulo que mostrava algo
    /// compartilhado a toda conta sem vínculo próprio (a TV padrão) continua mostrando só para ela. Gravada uma única vez
    /// pela migration que criou a coluna; toda conta criada pelo código depois disso nasce sem a marca e nunca a ganha.
    /// </summary>
    public bool PredatesModuleInvites { get; private set; }

    /// <summary>
    /// Since when this guest account manages the other people (ADR 0051); null = it does not. Not a role and not a permission of the
    /// catalog: only the owner gives it, one account at a time, and no invite carries it.
    /// </summary>
    public DateTimeOffset? PeopleManagerSince { get; private set; }

    public bool IsPeopleManager => PeopleManagerSince is not null && Role == AccountRoles.Guest;

    /// <summary>The IANA time zone in which the days and the hours of the limits of use are counted; null = the default of the installation.</summary>
    public string? TimeZone { get; private set; }

    public static User Create(string email, string displayName, string passwordHash, DateTimeOffset now) =>
        Build(IdGenerator.NewId(), email, displayName, passwordHash, now, AccountRoles.Owner);

    /// <summary>Conta de convidado: só faz o que as permissões concedidas a ela (<see cref="UserGrant"/>) dizem.</summary>
    public static User CreateGuest(string email, string displayName, string passwordHash, DateTimeOffset now) =>
        CreateGuest(IdGenerator.NewId(), email, displayName, passwordHash, now);

    /// <param name="id">For who needs the id before the instant in which the account is born.</param>
    public static User CreateGuest(Guid id, string email, string displayName, string passwordHash, DateTimeOffset now) =>
        Build(id, email, displayName, passwordHash, now, AccountRoles.Guest);

    private static User Build(Guid id, string email, string displayName, string passwordHash, DateTimeOffset now, string role)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(email);
        ArgumentException.ThrowIfNullOrWhiteSpace(displayName);
        ArgumentException.ThrowIfNullOrEmpty(passwordHash);

        return new User
        {
            Id = id,
            Email = EmailRules.Normalize(email),
            DisplayName = displayName.Trim(),
            PasswordHash = passwordHash,
            CreatedAt = now,
            Role = role,
            PredatesModuleInvites = false,
        };
    }

    /// <summary>Revoga o acesso. O dono não se revoga por aqui: só convidado.</summary>
    public void Disable(DateTimeOffset now)
    {
        if (Role != AccountRoles.Guest)
        {
            throw new InvalidOperationException("Só a conta de convidado pode ser revogada.");
        }

        DisabledAt ??= now;
        PeopleManagerSince = null;
    }

    /// <summary>Makes the account an administrator of people. Only a guest whose access is not blocked.</summary>
    public void MakePeopleManager(DateTimeOffset now)
    {
        if (Role != AccountRoles.Guest || IsBlocked)
        {
            throw new InvalidOperationException("Only an active guest account can manage people.");
        }

        PeopleManagerSince ??= now;
    }

    public void RemovePeopleManager() => PeopleManagerSince = null;

    public void SetTimeZone(string? timeZone) => TimeZone = timeZone;

    /// <summary>Pausa o acesso, sem apagar nada. Só convidado, e conta já revogada não se pausa.</summary>
    public void Pause(DateTimeOffset now)
    {
        if (Role != AccountRoles.Guest)
        {
            throw new InvalidOperationException("Só a conta de convidado pode ser pausada.");
        }

        if (IsDisabled)
        {
            throw new InvalidOperationException("Conta revogada não se pausa.");
        }

        PausedAt ??= now;
    }

    /// <summary>Retoma uma conta pausada; sem pausa, não faz nada.</summary>
    public void Resume() => PausedAt = null;

    /// <summary>
    /// A pessoa escolheu o nome. Confere de novo as regras (o endpoint já conferiu e mostra o erro; aqui é a trava do
    /// domínio) e grava o texto normalizado.
    /// </summary>
    /// <exception cref="ArgumentException">Nome fora das regras.</exception>
    public void SetDisplayName(string name, DateTimeOffset now)
    {
        var result = DisplayNameRules.Normalize(name);
        if (result.Value is not { } normalized)
        {
            throw new ArgumentException("Nome fora das regras.", nameof(name));
        }

        DisplayName = normalized;
        DisplayNameConfirmedAt = now;
    }

    public bool IsLockedOut(DateTimeOffset now) => LockoutUntil is { } until && until > now;

    /// <summary>Quanto falta para o bloqueio acabar (zero se não há bloqueio).</summary>
    public TimeSpan RemainingLockout(DateTimeOffset now) =>
        LockoutUntil is { } until && until > now ? until - now : TimeSpan.Zero;

    // A falha NÃO é contada aqui: somar em memória e gravar de volta perdia tentativas paralelas. O contador e o bloqueio
    // progressivo vivem em FailedLoginCounter (um UPDATE atômico no banco).

    /// <summary>O sucesso zera o contador e o bloqueio.</summary>
    public void RegisterSuccess()
    {
        FailedLoginCount = 0;
        LockoutUntil = null;
    }

    public void ReplacePasswordHash(string passwordHash)
    {
        ArgumentException.ThrowIfNullOrEmpty(passwordHash);
        PasswordHash = passwordHash;
    }
}
