using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class MultipleTvsTests
{
    [Fact]
    public async Task DeletingATv_RecordsTheOrigin_CleansOnlyItsDependentData_AndIsIdempotent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var targetAgent = await app.PairAsync("PC para remover");
        var otherAgent = await app.PairAsync("PC para manter");
        var targetTvId = await CreateTvAsync(app, targetAgent.Slug, "TV para remover");
        var otherTvId = await CreateTvAsync(app, otherAgent.Slug, "TV para manter");
        var now = app.Time.GetUtcNow();
        var ownerId = await OwnerIdAsync(app);

        await using (var db = app.Db())
        {
            foreach (var tvId in new[] { targetTvId, otherTvId })
            {
                db.Shortcuts.Add(Shortcut.Create(tvId, $"com.exemplo.{tvId:N}", "Exemplo", 1, now));
                db.PowerSchedules.Add(PowerSchedule.Create(tvId, tvId == targetTvId ? targetAgent.Slug : otherAgent.Slug,
                    ownerId, true, now.AddHours(1), "America/Sao_Paulo", now));
                db.SiriTokens.Add(SiriToken.Create(ownerId, tvId, $"chave-{tvId:N}", Guid.NewGuid().ToByteArray(), ["power_off"], now, null));
                db.TvLivre.Add(TvLivreEntry.Create(tvId, now));
                db.CleanupReports.Add(CleanupReportEntry.Completed(tvId, "manual", "teste", now, 1, null, null, 0, "[]"));
            }
            await db.SaveChangesAsync(Ct);
        }

        using (var removed = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{targetTvId}",
                   forwardedFor: "203.0.113.28", userAgent: "navegador-remocao/1.0"))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var repeated = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{targetTvId}"))
        {
            repeated.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await using var check = app.Db();
        (await check.Tvs.AnyAsync(t => t.Id == targetTvId, Ct)).Should().BeFalse();
        (await check.Shortcuts.AnyAsync(x => x.TvId == targetTvId, Ct)).Should().BeFalse();
        (await check.PowerSchedules.AnyAsync(x => x.TvId == targetTvId, Ct)).Should().BeFalse();
        (await check.SiriTokens.AnyAsync(x => x.TvId == targetTvId, Ct)).Should().BeFalse();
        (await check.TvLivre.AnyAsync(x => x.TvId == targetTvId, Ct)).Should().BeFalse();
        (await check.CleanupReports.AnyAsync(x => x.TvId == targetTvId, Ct)).Should().BeFalse();
        (await check.Shortcuts.AnyAsync(x => x.TvId == otherTvId, Ct)).Should().BeTrue();
        (await check.PowerSchedules.AnyAsync(x => x.TvId == otherTvId, Ct)).Should().BeTrue();
        (await check.SiriTokens.AnyAsync(x => x.TvId == otherTvId, Ct)).Should().BeTrue();
        (await check.TvLivre.AnyAsync(x => x.TvId == otherTvId, Ct)).Should().BeTrue();
        (await check.CleanupReports.AnyAsync(x => x.TvId == otherTvId, Ct)).Should().BeTrue();

        var audit = await check.CommandAudit.AsNoTracking().Where(a => a.Command == TvCommandNames.Remove).SingleAsync(Ct);
        audit.UserId.Should().Be(ownerId);
        audit.TvId.Should().Be(targetTvId);
        audit.AgentId.Should().Be(targetAgent.Slug);
        audit.Detail.Should().Be($"kind=android agent={targetAgent.Slug}", "sem o agente conectado, os atalhos de pacote comum indicam Android");
        audit.Ip.Should().Be("203.0.113.28");
        audit.UserAgent.Should().Be("navegador-remocao/1.0");

        var permanent = await check.TvRemovalAudit.AsNoTracking().SingleAsync(Ct);
        permanent.UserId.Should().Be(ownerId);
        permanent.TvId.Should().Be(targetTvId);
        permanent.AgentId.Should().Be(targetAgent.Slug);
        permanent.Kind.Should().Be("android");
        permanent.Ip.Should().Be("203.0.113.28");
        permanent.UserAgent.Should().Be("navegador-remocao/1.0");
    }

    [Fact]
    public async Task DeletingATv_WhenTheAuditCannotBeWritten_RollsBackTheRemoval()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services =>
            {
                services.RemoveAll<ITvCommandAudit>();
                services.AddScoped<ITvCommandAudit, ThrowingAudit>();
            },
        });
        using var authenticator = await ConfirmedOwnerAsync(app);
        var agent = await app.PairAsync("PC sem trilha", keepTv: true);
        var now = app.Time.GetUtcNow();
        var ownerId = await OwnerIdAsync(app);
        await using var before = app.Db();
        var tvId = await before.Tvs.Where(tv => tv.AgentSlug == agent.Slug).Select(tv => tv.Id).SingleAsync(Ct);
        before.Shortcuts.Add(Shortcut.Create(tvId, "com.exemplo.preservado", "Exemplo", 1, now));
        before.PowerSchedules.Add(PowerSchedule.Create(tvId, agent.Slug, ownerId, true, now.AddHours(1), "America/Sao_Paulo", now));
        before.SiriTokens.Add(SiriToken.Create(ownerId, tvId, "chave-preservada", Guid.NewGuid().ToByteArray(), ["power_off"], now, null));
        before.TvLivre.Add(TvLivreEntry.Create(tvId, now));
        before.CleanupReports.Add(CleanupReportEntry.Completed(tvId, "manual", "teste", now, 1, null, null, 0, "[]"));
        await before.SaveChangesAsync(Ct);

        using var response = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{tvId}");
        response.StatusCode.Should().Be(HttpStatusCode.InternalServerError);

        await using var after = app.Db();
        (await after.Tvs.AnyAsync(tv => tv.Id == tvId, Ct)).Should().BeTrue("sem a trilha que identifica a remoção, a TV não pode sumir");
        (await after.Shortcuts.AnyAsync(x => x.TvId == tvId, Ct)).Should().BeTrue("a remoção falha inteira, com os atalhos");
        (await after.PowerSchedules.AnyAsync(x => x.TvId == tvId, Ct)).Should().BeTrue();
        (await after.SiriTokens.AnyAsync(x => x.TvId == tvId, Ct)).Should().BeTrue();
        (await after.TvLivre.AnyAsync(x => x.TvId == tvId, Ct)).Should().BeTrue();
        (await after.CleanupReports.AnyAsync(x => x.TvId == tvId, Ct)).Should().BeTrue();
        (await after.TvRemovalAudit.AnyAsync(Ct)).Should().BeFalse("a trilha permanente não pode existir sem a remoção");
    }

    [Fact]
    public async Task DeletingATv_WithTheAgentOffline_UsesTheKindTheShortcutsIndicate_InsteadOfUnknown()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var agent = await app.PairAsync("PC Samsung offline");
        var tvId = await CreateTvAsync(app, agent.Slug, "TV Samsung offline");
        await using (var db = app.Db())
        {
            db.Shortcuts.Add(Shortcut.Create(tvId, "samsung.app.exemplo", "Exemplo", 1, app.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        using var removed = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{tvId}");
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);

        await using var check = app.Db();
        (await check.TvRemovalAudit.AsNoTracking().SingleAsync(Ct)).Kind.Should().Be("samsung");
        (await check.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.Remove, Ct))
            .Detail.Should().Be($"kind=samsung agent={agent.Slug}");
    }

    [Fact]
    public async Task DeletingATv_WhileTheComputerIsBeingSwitched_RecordsTheComputerTheTvHadWhenItWasRemoved()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var oldAgent = await app.PairAsync("PC antigo");
        var newAgent = await app.PairAsync("PC novo");
        var tvId = await CreateTvAsync(app, oldAgent.Slug, "TV em disputa");

        // Segura a remoção entre a leitura da TV e o DELETE (o apagar das telas é um comando da própria remoção): é nessa
        // janela que a troca de computador confirmava e a trilha ficava com o computador antigo de uma TV já ligada ao novo.
        await app.ExecuteSqlAsync("""
            CREATE FUNCTION tv.hold_removal() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN PERFORM pg_sleep(1.5); RETURN NULL; END $$;
            CREATE TRIGGER hold_removal BEFORE DELETE ON tv.tv_layouts
                FOR EACH STATEMENT EXECUTE FUNCTION tv.hold_removal();
            """);

        var removal = app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{tvId}");
        await Task.Delay(TimeSpan.FromMilliseconds(500), Ct);
        var switching = app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = newAgent.Slug });
        using var removed = await removal;
        using var switched = await switching;

        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        switched.StatusCode.Should().Be(HttpStatusCode.NotFound, "a troca espera a remoção terminar e então a TV já não existe");
        await using var check = app.Db();
        var permanent = await check.TvRemovalAudit.AsNoTracking().SingleAsync(Ct);
        permanent.AgentId.Should().Be(oldAgent.Slug);
        (await check.Tvs.AnyAsync(t => t.Id == tvId, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task DeletingATv_WhileASwitchIsInFlight_WaitsForItAndRecordsTheNewComputer()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        var oldAgent = await app.PairAsync("PC antigo");
        var newAgent = await app.PairAsync("PC novo");
        var tvId = await CreateTvAsync(app, oldAgent.Slug, "TV em disputa");

        // Segura a troca depois do UPDATE, ainda sem confirmar: quem remove a TV nesse intervalo tem de esperar o commit
        // e ler o computador novo, não o que ficou na leitura anterior.
        await app.ExecuteSqlAsync("""
            CREATE FUNCTION tv.hold_switch() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN PERFORM pg_sleep(1.5); RETURN NULL; END $$;
            CREATE TRIGGER hold_switch AFTER UPDATE ON tv.tvs
                FOR EACH ROW EXECUTE FUNCTION tv.hold_switch();
            """);

        var switching = app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = newAgent.Slug });
        await Task.Delay(TimeSpan.FromMilliseconds(500), Ct);
        var removal = app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{tvId}");
        using var switched = await switching;
        using var removed = await removal;

        switched.StatusCode.Should().Be(HttpStatusCode.OK);
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using var check = app.Db();
        (await check.TvRemovalAudit.AsNoTracking().SingleAsync(Ct)).AgentId.Should().Be(newAgent.Slug);
        (await check.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.Remove, Ct))
            .Detail.Should().Contain(newAgent.Slug);
    }

    private sealed class ThrowingAudit : ITvCommandAudit
    {
        public Task RecordAsync(CommandAuditEntry entry, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("banco fora do ar");
    }
}
