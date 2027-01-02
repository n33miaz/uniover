using System.Diagnostics.CodeAnalysis;
using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Features.TvLivre;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class TvLivreTests
{
    // ---- a vez por TV vale entre instâncias ----

    [SuppressMessage("Security", "CA2100:Review SQL queries for security vulnerabilities", Justification = "O nome da função vem de constantes do próprio teste.")]
    private static async Task<bool> AdvisoryAsync(NpgsqlConnection connection, string function, long key)
    {
        await using var command = new NpgsqlCommand($"SELECT {function}(@key)", connection);
        command.Parameters.AddWithValue("key", key);
        return (bool)(await command.ExecuteScalarAsync(Ct))!;
    }

    [Fact]
    public async Task TheTurn_IsAPostgresAdvisoryLock_ThatAnotherSessionCannotTake_UntilItIsReleased()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var requests = app.Services.GetRequiredService<ITvLivreRequests>();
        var tv = Guid.NewGuid();
        await using var otherInstance = new NpgsqlConnection(app.Database.OwnerConnection);
        await otherInstance.OpenAsync(Ct);

        var first = await requests.TryBeginAsync(tv, Ct);

        first.Should().NotBeNull();
        (await requests.TryBeginAsync(tv, Ct)).Should().BeNull("a mesma TV só tem um passo por vez");
        (await AdvisoryAsync(otherInstance, "pg_try_advisory_lock", TvLivreRequests.KeyOf(tv))).Should().BeFalse("outra sessão do banco não toma a vez");
        await using (var otherTv = await requests.TryBeginAsync(Guid.NewGuid(), Ct))
        {
            otherTv.Should().NotBeNull("TVs diferentes não dividem a vez");
        }

        await first!.DisposeAsync();

        (await AdvisoryAsync(otherInstance, "pg_try_advisory_lock", TvLivreRequests.KeyOf(tv))).Should().BeTrue("o descarte soltou a trava");
        (await requests.TryBeginAsync(tv, Ct)).Should().BeNull("agora é a outra sessão que a tem");
        (await AdvisoryAsync(otherInstance, "pg_advisory_unlock", TvLivreRequests.KeyOf(tv))).Should().BeTrue();
        await using var again = await requests.TryBeginAsync(tv, Ct);
        again.Should().NotBeNull();
    }

    [Fact]
    public async Task AStep_WhileAnotherInstanceHoldsTheTurn_Returns409Busy_AndRunsOnceItIsReleased()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        await using var otherInstance = new NpgsqlConnection(app.Database.OwnerConnection);
        await otherInstance.OpenAsync(Ct);
        var key = TvLivreRequests.KeyOf(await TvIdAsync(app));
        (await AdvisoryAsync(otherInstance, "pg_try_advisory_lock", key)).Should().BeTrue();

        using (var busy = await Within(app.PostAsync($"{Base}/install")))
        {
            busy.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await TvApp.JsonAsync(busy)).GetProperty("type").GetString().Should().EndWith("/tv-livre-busy");
        }

        await using (var db = app.Db())
        {
            (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "o comando nem saiu");
        }

        (await AdvisoryAsync(otherInstance, "pg_advisory_unlock", key)).Should().BeTrue();
        var request = app.PostAsync($"{Base}/install");
        await StateThenReplyAsync(agent, await NextAsync(agent, "tv.livre.v1"));
        (await Within(request)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task TheState_ThatAnotherInstanceStoredInTheDatabase_IsFoundByThePollingWait()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);

        // O agente está ligado a outra instância: aqui só chega o resultado do comando, e o estado entra no banco por lá.
        var request = app.PostAsync($"{Base}/install");
        var command = await NextAsync(agent, "tv.livre.v1");
        await TvApp.ReplyAsync(agent, command);
        var requestId = command.GetProperty("body").GetProperty("requestId").GetString();
        var tvId = await TvIdAsync(app);
        await app.ExecuteSqlAsync($$"""
            INSERT INTO tv.tv_livre (tv_id, revision, updated_at, state_json, state_request_id, state_at)
            VALUES ('{{tvId}}', 0, now(),
                '{"supported":true,"installed":true,"isHome":false,"version":"7.7.7","apps":[],"at":"2026-10-31T12:00:00Z"}'::jsonb,
                '{{requestId}}', now())
            ON CONFLICT (tv_id) DO UPDATE SET state_json = EXCLUDED.state_json,
                state_request_id = EXCLUDED.state_request_id, state_at = EXCLUDED.state_at
            """);
        using var response = await app.AdvanceWhilePendingAsync(request);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var view = await TvApp.JsonAsync(response);
        view.GetProperty("version").GetString().Should().Be("7.7.7");
        view.GetProperty("installed").GetBoolean().Should().BeTrue();
    }

    // ---- a revisão é reservada no banco ----

    [Fact]
    public async Task NextRevision_IsReservedAtomically_EvenWithManyParallelWriters()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var tv = Guid.NewGuid();

        var revisions = await Task.WhenAll(Enumerable.Range(0, 20).Select(async _ =>
        {
            await using var scope = app.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<TvLivreStore>().NextRevisionAsync(tv, Ct);
        }));

        revisions.Order().Should().Equal(Enumerable.Range(1, 20), "duas aplicações nunca usam o mesmo número, e a primeira cria a linha");
        await using var db = app.Db();
        (await db.TvLivre.AsNoTracking().SingleAsync(e => e.TvId == tv, Ct)).Revision.Should().Be(20);
    }

    [Fact]
    public async Task NextRevision_KeepsTheStoredConfigAndPhoto_OfTheRowItIncrements()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await SaveConfigAsync(app, Config());
        (await PutPhotoAsync(app, Jpeg(2000))).Dispose();

        await using var db = app.Db();
        var stored = await db.TvLivre.AsNoTracking().SingleAsync(Ct);

        await using (var scope = app.Services.CreateAsyncScope())
        {
            (await scope.ServiceProvider.GetRequiredService<TvLivreStore>().NextRevisionAsync(stored.TvId, Ct)).Should().Be(1);
        }

        var row = await db.TvLivre.AsNoTracking().SingleAsync(e => e.TvId == stored.TvId, Ct);
        row.Revision.Should().Be(1);
        row.ConfigJson.Should().NotBeNull();
        row.PhotoData!.Length.Should().Be(2000);
    }

    [Fact]
    public async Task TheCommandsLimit_AlsoCoversTheLivreSteps_With429AndRetryAfter()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { CommandsPermitted = 2 });
        app.PassReconnectGrace();

        for (var i = 0; i < 2; i++)
        {
            using var allowed = await app.PostAsync($"{Base}/refresh");
            allowed.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, "o agente está fora, mas o limite ainda não estourou");
        }

        using var limited = await app.PostAsync($"{Base}/install");

        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        limited.Headers.RetryAfter.Should().NotBeNull();
    }

    // ---- banco ----

    [Fact]
    public async Task TheMigration_MatchesTheModelSnapshot_AndTheTableHasItsColumns()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var db = app.Db();

        db.Database.HasPendingModelChanges().Should().BeFalse("o modelo do código e o último snapshot de migration precisam coincidir");
        await app.ExecuteSqlAsync(
            "INSERT INTO tv.tv_livre (tv_id, revision, updated_at) VALUES ('0192f1e4-0000-7000-8000-0000000000a1', 0, now())");
        (await db.TvLivre.AsNoTracking().SingleAsync(Ct)).Revision.Should().Be(0);
    }

    [Fact]
    public async Task TheViewAfterConfigAndPhoto_ListsBothInOneRow()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await SaveConfigAsync(app, Config());
        (await PutPhotoAsync(app, Jpeg(2000))).Dispose();

        await using var db = app.Db();
        var row = await db.TvLivre.AsNoTracking().SingleAsync(Ct);
        row.ConfigJson.Should().NotBeNull();
        row.PhotoData!.Length.Should().Be(2000);
        row.PhotoSha256.Should().HaveLength(64);
        (await db.TvLivre.CountAsync(Ct)).Should().Be(1, "uma linha por TV");
    }
}
