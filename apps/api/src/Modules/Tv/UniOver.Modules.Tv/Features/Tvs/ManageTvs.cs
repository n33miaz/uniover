using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// Administração das TVs e das filiações. O tipo vem da capacidade anunciada pelo agente conectado em vez de uma
/// configuração duplicada: <c>tv.kind.android</c>, <c>tv.kind.samsung</c> e <c>tv.kind.roku</c> são declarações que o agente já
/// envia à API.
/// </summary>
internal sealed class ManageTvsHandler(
    TvDbContext db, IAgentDirectory agents, IAgentPresenceReader presence, TimeProvider time, ITvCommandAudit audit,
    ITvCleanupSettingsPublisher cleanupPublisher, TvLinkWatcher watcher, ITvAgentResolver resolver,
    TvLinkedAgents linked, IAccountDirectory accounts, IEventBus? events = null)
{
    /// <summary>The TVs the account sees. The PC is named only on the ones it owns.</summary>
    public async Task<TvListResponse> ListAsync(
        IReadOnlyList<TvTarget> visible, IReadOnlyCollection<Guid> owned, Guid? accountDefault, CancellationToken cancellationToken)
    {
        var ids = visible.Select(t => t.Id).ToHashSet();
        var tvs = await db.Tvs.AsNoTracking().Where(t => ids.Contains(t.Id)).OrderByDescending(t => t.IsDefault).ThenBy(t => t.Name).ToListAsync(cancellationToken);
        return new TvListResponse([.. tvs.Select(ToSummary).Select(tv => tv with
        {
            AgentSlug = owned.Contains(tv.Id) ? tv.AgentSlug : null,
            IsOwner = owned.Contains(tv.Id),
            IsAccountDefault = tv.Id == accountDefault,
        })]);
    }

    public async Task<(TvSummary? Tv, string? Error)> CreateAsync(CreateTvRequest request, TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        var errors = Validate(request.AgentSlug, request.Name, requireAgent: true, out var name);
        if (errors.Count > 0)
        {
            return (null, "invalid");
        }

        var listing = await agents.FindAsync(request.AgentSlug!, cancellationToken);
        if (listing is null || listing.Revoked)
        {
            return (null, "invalid");
        }

        if (await db.Tvs.AnyAsync(t => t.AgentSlug == listing.Slug, cancellationToken))
        {
            return (null, "agent-in-use");
        }

        var now = time.GetUtcNow();
        var tv = ConfiguredTv.Create(name, listing.Slug, isDefault: false, origin.UserId, now);
        db.Tvs.Add(tv);
        try
        {
            // A TV e a trilha usam o mesmo contexto, portanto nenhum dos dois fica sem o outro se a gravação falhar.
            await audit.RecordAsync(CommandAuditEntry.Create(
                origin.UserId, tv.AgentSlug, TvCommandNames.Add, AuditDetail(KindFromPresence(listing.Slug) ?? "unknown", listing.Slug), ok: true, errorCode: null,
                latencyMs: null, origin.Client, now, tv.Id), cancellationToken);
            // O RecordAsync já grava; o salvamento explícito garante a TV mesmo que o adaptador de trilha mude.
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (IsAgentTaken(ex))
        {
            // Another request put a TV on this PC after the check above: same answer as when it was already there.
            db.ChangeTracker.Clear();
            return (null, "agent-in-use");
        }

        return (ToSummary(tv), null);
    }

    /// <summary>The unique index on the PC refused the row: one PC drives one TV.</summary>
    internal static bool IsAgentTaken(DbUpdateException exception) =>
        exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "ix_tvs_agent_slug" };

    /// <summary>
    /// A change of PC always needs the confirmation. It is decided here, on the locked row, so that a change made meanwhile by
    /// another request cannot turn an unconfirmed rename into a move.
    /// </summary>
    public async Task<(TvSummary? Tv, string? Error)> UpdateAsync(
        Guid id, UpdateTvRequest request, TvCommandOrigin origin, bool moveConfirmed, CancellationToken cancellationToken)
    {
        var userId = origin.UserId;
        var errors = Validate(request.AgentSlug, request.Name, requireAgent: false, out var name);
        if (request.Name is not null && name is null && errors.Count == 0)
        {
            name = string.Empty;
        }
        if (!ConfiguredTv.IsValidRestrictedPackages(request.RestrictedBackgroundPackages))
        {
            return (null, "invalid-packages");
        }

        if (!ConfiguredTv.IsValidFocusPackages(request.FocusPackages))
        {
            return (null, "invalid-focus-packages");
        }

        if (errors.Count > 0 || (request.AgentSlug is null && name is null && request.AllowBackgroundAppClosing is null
            && request.FocusModeEnabled is null && request.ShortAnimationsEnabled is null && request.RestrictedBackgroundPackages is null
            && request.FocusClosesBackground is null && request.FocusPackages is null
            && request.AutoMaintenanceEnabled is null))
        {
            return (null, "invalid");
        }

        // A troca de computador e a remoção disputam a mesma TV: a linha fica bloqueada até o commit, e só depois dela é lida.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvRowLock.LockAsync(db, id, cancellationToken);
        var tv = await db.Tvs.SingleOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (tv is null)
        {
            return (null, "missing");
        }

        var agentSlug = tv.AgentSlug;
        if (request.AgentSlug is not null)
        {
            var listing = await agents.FindAsync(request.AgentSlug, cancellationToken);
            // It only moves between PCs this account paired. Keeping its PC is not a move.
            if (listing is null || listing.Revoked
                || (listing.Slug != tv.AgentSlug && !await linked.CanMoveAsync(userId, tv, listing.Slug, cancellationToken)))
            {
                return (null, "invalid");
            }

            if (listing.Slug != tv.AgentSlug && await db.Tvs.AnyAsync(t => t.AgentSlug == listing.Slug, cancellationToken))
            {
                return (null, "agent-in-use");
            }

            if (listing.Slug != tv.AgentSlug && !moveConfirmed)
            {
                return (null, ConfirmationMissing);
            }

            agentSlug = listing.Slug;
        }

        // Every setting is something the PC does to the TV.
        if (agentSlug is null && WantsSettings(request))
        {
            return (null, "unsupported");
        }

        var agent = agentSlug is null ? null : presence.Get(agentSlug);

        // Samsung (Tizen) e Roku não têm esses ajustes: ligar algum é recusado de forma explícita; desligar é sempre aceito.
        if (WantsLightSettings(request) && ShortcutFamily.KindOf(agent?.Capabilities) is "samsung" or "roku")
        {
            return (null, "unsupported");
        }

        // Agente presente que não entende o fechamento no Modo Foco: ligar a opção seria um interruptor que não faz nada.
        if (IsFocusClosesUnsupported(request, agent))
        {
            return (null, "unsupported");
        }

        // Mesma razão: o agente presente que não recebe o catálogo o ignoraria, e a tela mostraria um catálogo que não vale.
        if (IsFocusCatalogUnsupported(request, agent))
        {
            return (null, "unsupported");
        }

        var now = time.GetUtcNow();
        var previousSlug = tv.AgentSlug;
        tv.Rebind(agentSlug, name, userId, now);
        var agentChanged = !string.Equals(previousSlug, agentSlug, StringComparison.Ordinal);
        if (agentChanged)
        {
            // Ninguém mais leva as teclas desta TV pelo canal direto do computador antigo: o aviso sai na mesma transação da troca.
            await PublishAccessRemovedAsync(previousSlug, null, cancellationToken);
        }

        var closingChanged = request.AllowBackgroundAppClosing is { } allow && tv.SetBackgroundAppClosing(allow, userId, now);
        var maintenanceChanged = request.AutoMaintenanceEnabled is { } maintenance
            && tv.SetAutoMaintenance(maintenance, userId, now);
        var lightChanged = tv.SetLightSettings(request.FocusModeEnabled, request.ShortAnimationsEnabled,
            request.RestrictedBackgroundPackages?.OfType<string>().ToArray(), userId, now, request.FocusClosesBackground);
        var catalogChanged = request.FocusPackages is { } focusPackages && tv.SetFocusCatalog([.. focusPackages.OfType<string>()], userId, now);
        lightChanged |= catalogChanged;
        try
        {
            if (closingChanged || lightChanged || maintenanceChanged)
            {
                // O EfCommandAudit usa este mesmo TvDbContext: um SaveChanges grava a TV e a trilha juntas.
                await audit.RecordAsync(
                    CommandAuditEntry.Create(
                        userId, tv.AgentSlug, TvCommandNames.CleanupSetting,
                        // A trilha guarda só o que mudou, nunca a lista de pacotes: o texto é curto e estável.
                        (closingChanged, lightChanged, maintenanceChanged) switch
                        {
                            (false, false, true) => tv.AutoMaintenanceEnabled ? "auto-maintenance=on" : "auto-maintenance=off",
                            (true, false, false) => tv.AllowBackgroundAppClosing ? "background-app-closing=on" : "background-app-closing=off",
                            (true, true, false) => "background-app-closing+light-settings",
                            (false, true, false) => "light-settings",
                            _ => "cleanup-settings",
                        },
                        ok: true, errorCode: null, latencyMs: null, origin.Client, now, tv.Id),
                    cancellationToken);
            }
            else
            {
                await db.SaveChangesAsync(cancellationToken);
            }
        }
        catch (DbUpdateException ex) when (IsAgentTaken(ex))
        {
            // Another request put a TV on this PC after the check above; the transaction is rolled back.
            db.ChangeTracker.Clear();
            return (null, "agent-in-use");
        }

        await transaction.CommitAsync(cancellationToken);

        if (request.AgentSlug is not null)
        {
            await watcher.SynchronizeBindingAsync(db, tv, resolver, current => watcher.Rebind(current.Id, current.AgentSlug!));
        }

        if (agentChanged)
        {
            // O computador antigo para o que tinha agendado nesta TV; o novo recebe as preferências dela.
            await ReconcileCleanupAsync(previousSlug, cancellationToken);
        }

        if (closingChanged || lightChanged || maintenanceChanged || agentChanged)
        {
            await ReconcileCleanupAsync(tv.AgentSlug, cancellationToken);
        }

        return (ToSummary(tv), null);
    }

    /// <summary>
    /// Deletes the TV, the installation-wide default included: the oldest TV left takes its place in the same transaction, and with
    /// none left there is no default. False when the TV does not exist.
    /// </summary>
    public async Task<bool> DeleteAsync(Guid id, TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        // Filiações e marcas mudam na mesma transação, sob o bloqueio que serializa quem mexe nelas.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);
        // Sem este bloqueio uma troca de computador confirmada entre a leitura e o DELETE deixaria a trilha com o computador antigo.
        await TvRowLock.LockAsync(db, id, cancellationToken);

        var tv = await db.Tvs.SingleOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (tv is null)
        {
            return false;
        }

        var members = await db.TvMembers.Where(m => m.TvId == id).ToListAsync(cancellationToken);
        // O tipo vem antes de os atalhos (a última pista com o agente fora do ar) serem apagados.
        var kind = await ResolveKindAsync(tv, cancellationToken);
        await DeleteDataAsync(db, id, cancellationToken);
        db.TvMembers.RemoveRange(members);
        db.Tvs.Remove(tv);
        await PublishAccessRemovedAsync(tv.AgentSlug, null, cancellationToken);
        await TvMembershipLedger.ReconcileAsync(db, id, [.. members.Select(m => m.UserId)], [], time.GetUtcNow(), cancellationToken);
        var now = time.GetUtcNow();
        TvMembershipLedger.Record(db, TvCommandNames.MemberRemove, members, origin.UserId, origin.Client, now);
        db.TvRemovalAudit.Add(TvRemovalAuditEntry.Create(id, origin.UserId, tv.AgentSlug ?? string.Empty, kind, origin.Client, now));
        // A trilha não tem FK para a TV: fica como evidência mesmo depois de os dados operacionais serem removidos.
        await audit.RecordAsync(CommandAuditEntry.Create(
            origin.UserId, tv.AgentSlug, TvCommandNames.Remove, AuditDetail(kind, tv.AgentSlug), ok: true, errorCode: null,
            latencyMs: null, origin.Client, now, tv.Id), cancellationToken);
        // Explícito: a remoção, a trilha permanente e a limpeza dos dados da TV só valem juntas, no commit abaixo.
        await db.SaveChangesAsync(cancellationToken);
        if (tv.IsDefault && await db.Tvs.Where(t => t.AgentSlug != null).OrderBy(t => t.CreatedAt).ThenBy(t => t.Id).FirstOrDefaultAsync(cancellationToken) is { } oldest)
        {
            // Only after the row of the former default is gone: the unique index accepts a single one.
            oldest.BecomeDefault();
            await db.SaveChangesAsync(cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        if (tv.IsDefault)
        {
            // After the commit, so that a concurrent reload cannot cache the deleted TV again.
            resolver.Invalidate();
        }

        await ReconcileCleanupAsync(tv.AgentSlug, cancellationToken);
        return true;
    }

    /// <summary>What a TV leaves in the tables without a foreign key to it, memberships aside.</summary>
    internal static async Task DeleteDataAsync(TvDbContext db, Guid id, CancellationToken cancellationToken)
    {
        await db.TvLayouts.Where(layout => layout.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.Shortcuts.Where(shortcut => shortcut.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.PowerSchedules.Where(schedule => schedule.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.SiriTokens.Where(token => token.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.TvLivre.Where(entry => entry.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.CleanupReports.Where(report => report.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.TvMemberConversions.Where(conversion => conversion.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.TvMemberRemovals.Where(removal => removal.TvId == id).ExecuteDeleteAsync(cancellationToken);
        await db.TvShareLinks.Where(link => link.TvId == id).ExecuteDeleteAsync(cancellationToken);
    }

    /// <summary>As últimas limpezas desta TV, da mais nova para a mais antiga; <c>null</c> se a TV não existe.</summary>
    public async Task<TvCleanupReportsResponse?> CleanupReportsAsync(Guid id, CancellationToken cancellationToken)
    {
        if (!await db.Tvs.AnyAsync(t => t.Id == id, cancellationToken))
        {
            return null;
        }

        var rows = await db.CleanupReports.AsNoTracking().Where(r => r.TvId == id)
            .OrderByDescending(r => r.StartedAt).Take(_cleanupReportsShown).ToListAsync(cancellationToken);
        return new TvCleanupReportsResponse([.. rows.Select(r => new TvCleanupReportItem(
            r.Kind, r.Trigger, r.StartedAt, r.DurationMs, r.MemoryBeforeMb, r.MemoryAfterMb, r.ClosedApps,
            PackagesOf(r.AppsClosed), r.BackgroundProcesses, r.SessionOpenMs, r.Result, r.Reason))]);
    }

    /// <summary>
    /// Só o <c>true</c> é recusado, e só quando o agente já se apresentou sem a capacidade. Agente que nunca se conectou desde
    /// que a API subiu não é conhecido: a preferência fica guardada e só chega a quem a anunciar.
    /// </summary>
    internal static bool IsFocusClosesUnsupported(UpdateTvRequest request, AgentPresenceInfo? info) =>
        request.FocusClosesBackground == true && info is not null
        && !info.Capabilities.Contains(Cleanup.CleanupSettingsPublisher.FocusClosesBackgroundCapability, StringComparer.Ordinal);

    /// <summary>
    /// Qualquer lista de catálogo é recusada quando o agente já se apresentou sem a capacidade (mesma regra do fechamento no
    /// foco). Agente que nunca se conectou desde que a API subiu não é conhecido: a lista fica guardada e só chega a quem a anunciar.
    /// </summary>
    internal static bool IsFocusCatalogUnsupported(UpdateTvRequest request, AgentPresenceInfo? info) =>
        request.FocusPackages is not null && info is not null
        && !info.Capabilities.Contains(Cleanup.CleanupSettingsPublisher.FocusCatalogCapability, StringComparer.Ordinal);

    private static bool WantsSettings(UpdateTvRequest request) =>
        WantsLightSettings(request) || request.AllowBackgroundAppClosing == true || request.AutoMaintenanceEnabled is not null;

    private static bool WantsLightSettings(UpdateTvRequest request) =>
        request.FocusModeEnabled == true || request.ShortAnimationsEnabled == true || request.RestrictedBackgroundPackages is { Count: > 0 }
        || request.FocusClosesBackground == true || request.FocusPackages is not null;

    public async Task<TvFocusCatalogResponse?> FocusCatalogAsync(Guid id, CancellationToken cancellationToken)
    {
        var tv = await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == id, cancellationToken);
        return tv is null ? null : new TvFocusCatalogResponse(tv.FocusCatalog(), ConfiguredTv.DefaultFocusPackages, tv.FocusPackages is not null);
    }

    public async Task<TvAppsResponse?> AppsAsync(Guid id, CancellationToken cancellationToken)
    {
        if (!await db.Tvs.AnyAsync(t => t.Id == id, cancellationToken)) return null;
        var apps = await db.Shortcuts.AsNoTracking().Where(s => s.TvId == id && s.Installed)
            .OrderBy(s => s.CustomLabel ?? s.TvLabel ?? s.Package)
            .Select(s => new TvAppOption(s.Package, s.CustomLabel ?? s.TvLabel ?? s.Package)).ToListAsync(cancellationToken);
        // A lista de bloqueio é a mesma que SetLightSettings aplica: o que não pode ser restringido nem é oferecido.
        return new TvAppsResponse([.. apps.Where(a => ConfiguredTv.CanRestrictInBackground(a.Package))]);
    }

    internal const string ConfirmationMissing = "confirmation";

    private const int _cleanupReportsShown = 10;

    private static string[] PackagesOf(string json)
    {
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<string[]>(json) ?? [];
        }
        catch (System.Text.Json.JsonException)
        {
            return [];
        }
    }

    public async Task<TvMembersResponse?> MembersAsync(Guid id, CancellationToken cancellationToken)
    {
        if (!await db.Tvs.AnyAsync(t => t.Id == id, cancellationToken))
        {
            return null;
        }

        var users = await db.TvMembers.AsNoTracking().Where(m => m.TvId == id).OrderBy(m => m.UserId).Select(m => m.UserId).ToListAsync(cancellationToken);
        return await WithNamesAsync(users, cancellationToken);
    }

    private async Task<TvMembersResponse> WithNamesAsync(List<Guid> members, CancellationToken cancellationToken)
    {
        IReadOnlyList<AccountName> names = members.Count == 0 ? [] : await accounts.NamesAsync(members, cancellationToken);
        return new TvMembersResponse(members, [.. names.Select(n => new TvMemberName(n.UserId, n.DisplayName))]);
    }

    public async Task<TvMembersResponse?> ReplaceMembersAsync(Guid id, IReadOnlyList<Guid>? userIds, CancellationToken cancellationToken) =>
        (await ReplaceMembersAsync(id, userIds, mayAdd: true, origin: null, cancellationToken)).Members;

    /// <summary>
    /// Without <paramref name="mayAdd"/> the list may only shrink: an id that is not a member yet refuses the whole request, and
    /// no account is looked up, so the answer says nothing about which accounts exist.
    /// </summary>
    /// <param name="origin">Who asked, for the trail and as the grantor; null when no account did.</param>
    public async Task<(TvMembersResponse? Members, bool AdditionRefused)> ReplaceMembersAsync(
        Guid id, IReadOnlyList<Guid>? userIds, bool mayAdd, TvCommandOrigin? origin, CancellationToken cancellationToken)
    {
        if (userIds is null || userIds.Count != userIds.Distinct().Count())
        {
            return (null, false);
        }

        // O que sai e o que entra é calculado sobre as filiações lidas já sob o bloqueio, para a marca de "retirada" sair
        // certa mesmo com outra gravação de filiação ao mesmo tempo. Quem continua na TV não é regravado.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);

        var memberTv = await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (memberTv is null)
        {
            return (null, false);
        }

        var current = await db.TvMembers.Where(m => m.TvId == id).ToListAsync(cancellationToken);
        var wanted = userIds.ToHashSet();
        var present = current.Select(m => m.UserId).ToHashSet();
        var removed = current.Where(m => !wanted.Contains(m.UserId)).ToList();
        var added = userIds.Where(userId => !present.Contains(userId)).ToList();
        if (added.Count > 0 && !mayAdd)
        {
            return (null, true);
        }

        var now = time.GetUtcNow();
        db.TvMembers.RemoveRange(removed);
        var entering = added.Select(userId => TvMember.Create(id, userId, now, TvMemberSources.Manual, origin?.UserId)).ToList();
        db.TvMembers.AddRange(entering);
        TvMembershipLedger.Record(db, TvCommandNames.MemberRemove, removed, origin?.UserId, origin?.Client, now);
        TvMembershipLedger.Record(db, TvCommandNames.MemberAdd, entering, origin?.UserId, origin?.Client, now);
        await TvMembershipLedger.ReconcileAsync(db, id, [.. removed.Select(m => m.UserId)], added, now, cancellationToken);
        await TvMembershipLedger.TrackRemovalsAsync(db, id, [.. removed.Select(m => m.UserId)], added, now, cancellationToken);
        await ForgetChoicesAsync(memberTv, removed, cancellationToken);
        if (removed.Count > 0)
        {
            // Quem saiu da TV deixa de levar teclas dela pelo canal direto (que não passa pela API a cada tecla): o aviso sai na outbox,
            // na mesma transação da filiação, e o Devices o repete até fechar o canal.
            await PublishAccessRemovedAsync(memberTv.AgentSlug, [.. removed.Select(m => m.UserId)], cancellationToken);
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return (await WithNamesAsync([.. userIds.Order()], cancellationToken), false);
    }

    /// <summary>The owner of the TV still sees it after leaving its members, so its choice stays.</summary>
    private async Task ForgetChoicesAsync(ConfiguredTv tv, List<TvMember> removed, CancellationToken cancellationToken)
    {
        var blind = new List<Guid>(removed.Count);
        foreach (var userId in removed.Select(m => m.UserId))
        {
            if (tv.AgentSlug is null ? tv.OwnerId != userId : !await agents.WasPairedByAsync(userId, tv.AgentSlug, cancellationToken))
            {
                blind.Add(userId);
            }
        }

        if (blind.Count > 0)
        {
            await TvMembershipLedger.ForgetChoicesAsync(db, tv.Id, blind, cancellationToken);
        }
    }

    /// <summary>Publica na outbox (sem salvar: o commit é o da mudança) que pessoas perderam a TV deste computador no canal direto.</summary>
    private async Task PublishAccessRemovedAsync(string? agentSlug, IReadOnlyList<Guid>? userIds, CancellationToken cancellationToken)
    {
        // The direct channel is the one of a PC.
        if (events is not null && agentSlug is not null)
        {
            await events.PublishAsync(new TvDirectAccessRemoved(IdGenerator.NewId(), time.GetUtcNow(), agentSlug, userIds), cancellationToken);
        }
    }

    /// <summary>
    /// A mudança já está gravada; se o agente não receber agora, recebe ao conectar de novo. O publicador alinha o
    /// computador ao vínculo confirmado na hora do envio (com TV, as preferências dela; sem TV, a manutenção desligada),
    /// então uma requisição que terminou depois de outra troca não reverte o que a troca mais nova entregou.
    /// </summary>
    private async Task ReconcileCleanupAsync(string? agentSlug, CancellationToken cancellationToken)
    {
        if (agentSlug is null)
        {
            return;
        }

        try
        {
            await cleanupPublisher.ReconcileAsync(agentSlug, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Entrega é melhor esforço: o administrador não deve ver erro numa preferência que ficou salva.
        }
    }

    internal TvSummary ToSummary(ConfiguredTv tv)
    {
        if (tv.AgentSlug is null)
        {
            return new TvSummary(tv.Id, tv.Name, tv.IsDefault, null, tv.Family, Online: false, [],
                StandardName: tv.StandardName, Nickname: tv.Nickname, AppOnly: true);
        }

        var info = presence.Get(tv.AgentSlug);
        var capabilities = info?.Capabilities ?? [];
        var kind = ShortcutFamily.KindOf(capabilities);
        return new TvSummary(tv.Id, tv.Name, tv.IsDefault, tv.AgentSlug, kind, info?.Connected == true, capabilities,
            tv.AllowBackgroundAppClosing, tv.FocusModeEnabled, tv.ShortAnimationsEnabled, tv.BackgroundPackages(), tv.FocusClosesBackground,
            tv.PermissionNeeded, tv.AutoMaintenanceEnabled, tv.Brand, tv.Model, tv.StandardName, tv.Nickname,
            watcher.ReadState(tv.AgentSlug).Link);
    }

    private static string AuditDetail(string kind, string? agentSlug) => agentSlug is null ? $"kind={kind}" : $"kind={kind} agent={agentSlug}";

    private string? KindFromPresence(string agentSlug)
    {
        var info = presence.Get(agentSlug);
        if (info?.Host?.TvKind is { } kind && ShortcutFamily.Kinds.Contains(kind))
        {
            return kind;
        }

        return ShortcutFamily.KindOf(info?.Capabilities);
    }

    /// <summary>
    /// O tipo da TV para a trilha: o que o agente declara; com o agente fora do ar, o que os atalhos da própria TV
    /// indicam (pacote <c>samsung.app.*</c> só existe na Samsung, <c>roku.app.*</c> só no Roku); sem nenhuma pista, <c>unknown</c>.
    /// </summary>
    private async Task<string> ResolveKindAsync(ConfiguredTv tv, CancellationToken cancellationToken)
    {
        if ((tv.AgentSlug is null ? tv.Family : KindFromPresence(tv.AgentSlug)) is { } declared)
        {
            return declared;
        }

        var packages = await db.Shortcuts.AsNoTracking().Where(s => s.TvId == tv.Id).Select(s => s.Package).Take(50).ToListAsync(cancellationToken);
        if (packages.Count == 0)
        {
            return "unknown";
        }

        var families = packages.Select(ShortcutFamily.KindOfPackage).Distinct().ToList();
        return families.Count == 1 ? families[0] : "unknown";
    }

    private static Dictionary<string, string[]> Validate(string? agentSlug, string? name, bool requireAgent, out string? normalizedName)
    {
        var errors = BindAgentValidator.ValidateName(name, out normalizedName);
        if ((requireAgent && !BindAgentValidator.IsPlausibleSlug(agentSlug)) || (agentSlug is not null && !BindAgentValidator.IsPlausibleSlug(agentSlug)))
        {
            errors["agentSlug"] = [BindAgentValidator.AgentRefused];
        }

        return errors;
    }
}

internal static class ManageTvsEndpoint
{
    public static void MapTvs(this IEndpointRouteBuilder group)
    {
        group.MapGet("/tvs", ListAsync).RequireAuthorization(TvAuth.Module).Produces<TvListResponse>();
        group.MapPost("/tvs", CreateAsync).RequireAuthorization(TvAuth.Module).Produces<TvSummary>().ProducesProblem(StatusCodes.Status409Conflict);
        group.MapPatch("/tvs/{id:guid}", UpdateAsync).RequireTvOwner().Produces<TvSummary>().ProducesProblem(StatusCodes.Status409Conflict);
        group.MapDelete("/tvs/{id:guid}", DeleteAsync).RequireTvOwner().Produces(StatusCodes.Status204NoContent);
        group.MapGet("/tvs/{id:guid}/members", MembersAsync).RequireTvOwner().Produces<TvMembersResponse>();
        group.MapGet("/tvs/{id:guid}/cleanup-reports", CleanupReportsAsync).RequireTvOwner().Produces<TvCleanupReportsResponse>();
        group.MapGet("/tvs/{id:guid}/apps", AppsAsync).RequireTvOwner().Produces<TvAppsResponse>();
        group.MapGet("/tvs/{id:guid}/focus-catalog", FocusCatalogAsync).RequireTvOwner().Produces<TvFocusCatalogResponse>();
        group.MapPut("/tvs/{id:guid}/members", ReplaceMembersAsync).RequireTvOwner().Produces<TvMembersResponse>();
    }

    private static async Task<IResult> ListAsync(ICurrentUser current, ITvOwnership ownership, TvSelectionService selection, ManageTvsHandler handler, CancellationToken ct)
    {
        if (current.UserId is not { } userId) return TvProblems.Unauthenticated();
        var visible = await selection.ListVisibleAsync(userId, ct);
        var owned = await ownership.OwnedAmongAsync(userId, [.. visible.Select(t => t.Id)], ct);
        var accountDefault = await selection.ResolveAsync(userId, requestedId: null, ct);
        return TypedResults.Ok(await handler.ListAsync(visible, owned, accountDefault?.Id, ct));
    }

    /// <summary>The answer to a change describes the TV as the list does. Only its owner changes it.</summary>
    private static async Task<TvSummary?> ForAccountAsync(TvSummary? tv, Guid userId, TvSelectionService selection, CancellationToken ct) =>
        tv is null ? null : tv with { IsOwner = true, IsAccountDefault = (await selection.ResolveAsync(userId, requestedId: null, ct))?.Id == tv.Id };

    private static async Task<IResult> CreateAsync(
        CreateTvRequest? request, ICurrentUser current, HttpContext http, ManageTvsHandler handler, TvsWithoutPcHandler withoutPc, TvLinkedAgents linked,
        TvSelectionService selection, CancellationToken ct)
    {
        if (request is null || TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        if (request.AgentSlug is null) return await RegisterWithoutPcAsync(request, origin, withoutPc, selection, ct);
        if (request.Family is not null || request.DeviceHash is not null || request.Separate is not null) return Result(null, "invalid");
        // A new TV only goes on a PC this account paired; another person's PC gets the same answer as an unknown one.
        if (!await linked.IsLinkedAsync(origin.UserId, request.AgentSlug, ct)) return Result(null, "invalid");
        if (await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        var (tv, error) = await handler.CreateAsync(request, origin, ct);
        return Result(await ForAccountAsync(tv, origin.UserId, selection, ct), error);
    }

    /// <summary>Asks for no confirmation: it only creates a record of the account, and reaches no PC and no TV.</summary>
    private static async Task<IResult> RegisterWithoutPcAsync(
        CreateTvRequest request, TvCommandOrigin origin, TvsWithoutPcHandler handler, TvSelectionService selection, CancellationToken ct)
    {
        var errors = TvWithoutPcValidator.Validate(request, out var name);
        if (errors.Count > 0) return ProblemDetailsExtensions.ValidationProblem(errors);
        var (tv, known) = await handler.RegisterAsync(
            name!, request.Family!, request.DeviceHash!, request.Separate == true, origin, ct);
        if (known is { } tvId)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "Esta TV parece já estar na sua conta.",
                type: ProblemDetailsExtensions.TypeBase + "tv-already-registered",
                extensions: new Dictionary<string, object?> { ["tvId"] = tvId });
        }

        return Result(await ForAccountAsync(tv, origin.UserId, selection, ct), tv is null ? "too-many" : null);
    }

    private static async Task<IResult> UpdateAsync(
        Guid id, UpdateTvRequest? request, ICurrentUser current, HttpContext http, ManageTvsHandler handler, TvsWithoutPcHandler withoutPc,
        TvSelectionService selection, CancellationToken ct)
    {
        if (request is null || TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        var missing = await TvOwnerAccess.MissingConfirmationAsync(http);
        // The administrator confirms every change of the TV; the other owners, only a change of PC.
        if (missing is not null && TvLinkedAgents.IsAdministrator(http.User)) return missing;
        if (request.SameAs is { } sameAs)
        {
            if (request != new UpdateTvRequest(null, null, SameAs: sameAs)) return Result(null, "invalid");
            if (missing is not null) return missing;
            var (joined, refusal) = await withoutPc.MergeAsync(id, sameAs, origin, ct);
            return Result(await ForAccountAsync(joined, origin.UserId, selection, ct), refusal);
        }

        var (tv, error) = await handler.UpdateAsync(id, request, origin, moveConfirmed: missing is null, ct);
        return missing is not null && error == ManageTvsHandler.ConfirmationMissing
            ? missing
            : Result(await ForAccountAsync(tv, origin.UserId, selection, ct), error);
    }

    private static async Task<IResult> DeleteAsync(Guid id, ICurrentUser current, HttpContext http, ManageTvsHandler handler, CancellationToken ct)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        if (await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        return await handler.DeleteAsync(id, origin, ct) ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    private static async Task<IResult> MembersAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.MembersAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> CleanupReportsAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.CleanupReportsAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> FocusCatalogAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.FocusCatalogAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> AppsAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.AppsAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> ReplaceMembersAsync(
        Guid id, UpdateTvMembersRequest? request, ICurrentUser current, HttpContext http, ManageTvsHandler handler, CancellationToken ct)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        if (await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        // Only the administrator picks accounts by id; the other owners remove people here.
        var (members, additionRefused) = await handler.ReplaceMembersAsync(
            id, request?.UserIds, mayAdd: TvLinkedAgents.IsAdministrator(http.User), origin, ct);
        if (additionRefused)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["userIds"] = ["Aqui você só pode retirar pessoas desta TV."],
            });
        }

        return members is null ? TypedResults.NotFound() : TypedResults.Ok(members);
    }

    private static IResult Result(TvSummary? tv, string? error) => error switch
    {
        null => TypedResults.Ok(tv!),
        "agent-in-use" => TvProblems.AgentInUse(),
        "missing" => TypedResults.NotFound(),
        "too-many" => Results.Problem(
            statusCode: StatusCodes.Status409Conflict, title: "Sua conta já tem TVs demais sem computador. Remova alguma antes.",
            type: ProblemDetailsExtensions.TypeBase + "tv-too-many"),
        "not-the-same" => Results.Problem(
            statusCode: StatusCodes.Status409Conflict, title: "Só dá para juntar uma TV sem computador com a mesma TV em um computador.",
            type: ProblemDetailsExtensions.TypeBase + "tv-merge-refused"),
        // Tipo próprio: a tela não pode confundir esta recusa com o 409 de "computador já em uso".
        "unsupported" => Results.Problem(
            statusCode: StatusCodes.Status409Conflict, title: "Esta TV não suporta esses ajustes.",
            type: ProblemDetailsExtensions.TypeBase + "tv-light-settings-unsupported"),
        "invalid-packages" => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
        {
            ["restrictedBackgroundPackages"] = ["Escolha até 100 apps válidos, sem repetir e sem apps do sistema, do lançador, do teclado ou do controle remoto."],
        }),
        "invalid-focus-packages" => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
        {
            ["focusPackages"] = ["Escolha até 50 apps válidos, sem repetir e sem apps do sistema, do lançador ou do teclado."],
        }),
        _ => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]> { ["body"] = ["Dados da TV inválidos."] }),
    };
}
