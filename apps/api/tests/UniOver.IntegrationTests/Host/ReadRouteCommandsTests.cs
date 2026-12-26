using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Shopping;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Training.BodyMetrics;
using UniOver.IntegrationTests.Training.Goals;
using UniOver.IntegrationTests.Training.Sessions;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Identity.Security;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Training.Domain;
using UniOver.Modules.Training.Domain.Foods;
using UniOver.Modules.Training.Domain.Routines;
using UniOver.Modules.Training.Domain.Sessions;
using UniOver.Modules.Tv.Domain;
using Microsoft.Extensions.DependencyInjection;

namespace UniOver.IntegrationTests.Host;

/// <summary>
/// Quantos comandos cada leitura da abertura do site manda ao banco. O banco fica longe da API: cada comando é uma viagem.
/// O número é o mesmo com 1 e com 20 linhas (uma leitura que cresce com os dados aparece aqui) e é exato: quem acrescenta um
/// comando vê qual rota passou do teto, e quem tira um baixa o teto junto, para o ganho não se perder depois sem ninguém ver.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class ReadRouteCommandsTests(PostgresFixture postgres)
{
    private const string IdentityUrl = "/api/v1/identity";
    private const string TvUrl = "/api/v1/tv";

    // Mais que os 30 s do cache das permissões, e bem menos que a vida do token de acesso.
    private static readonly TimeSpan PastTheCache = TimeSpan.FromSeconds(31);

    private static readonly string[] TvModule = ["module:tv"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>As medidas de um teste; a conferência no fim mostra todas de uma vez.</summary>
    private sealed class Measures(CommandCounter counter)
    {
        private readonly List<(string Route, int Ceiling, IReadOnlyList<string> Commands)> _all = [];

        /// <summary>
        /// Mede a rota já aquecida (os caches curtos do processo cheios). São três medidas e vale a menor: um serviço de fundo
        /// que consulte o banco no mesmo instante só pode somar comandos.
        /// </summary>
        public async Task AddAsync(string route, int ceiling, Func<Task<HttpResponseMessage>> send, Func<Task>? before = null)
        {
            IReadOnlyList<string>? least = null;
            for (var i = 0; i < 4; i++)
            {
                if (before is not null)
                {
                    await before();
                }

                var commands = await counter.DuringAsync(async () =>
                {
                    using var response = await send();
                    response.StatusCode.Should().BeOneOf([HttpStatusCode.OK, HttpStatusCode.NoContent], route);
                });
                if (i > 0 && (least is null || commands.Count < least.Count))
                {
                    least = commands;
                }
            }

            _all.Add((route, ceiling, least!));
        }

        public void Check()
        {
            var report = string.Join('\n', _all.Select(m => $"{m.Route}: {m.Commands.Count} (teto {m.Ceiling})"));
            var wrong = _all.Where(m => m.Commands.Count != m.Ceiling)
                .Select(m => $"{m.Route}: {m.Commands.Count} em vez de {m.Ceiling} [{string.Join(" | ", m.Commands)}]").ToList();
            Assert.True(wrong.Count == 0, $"Comandos ao banco fora do teto:\n{string.Join('\n', wrong)}\n\nTodas as rotas:\n{report}");
        }
    }

    [Fact]
    public async Task ThePermissionsAndTheLimitsOfAGuest_AreReadInOneCommand()
    {
        var counter = new CommandCounter();
        await using var app = await TrainingApp.StartAsync(
            postgres, new TrainingAppOptions { FakeClock = true, ConfigureServices = counter.Watch });
        var guest = await app.NewGuestAsync("Alice", permissions: null, ipSuffix: 41);
        var grants = app.Services.GetRequiredService<AccessGrantsService>();

        // Never through the cache, and the least of three: a background service that reads at the same instant only adds commands.
        var least = int.MaxValue;
        for (var i = 0; i < 3; i++)
        {
            grants.Invalidate(guest.UserId);
            least = Math.Min(least, (await counter.DuringAsync(() => grants.GetAsync(guest.UserId, Ct))).Count);
        }

        least.Should().Be(1);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(20)]
    public async Task TheSessionShoppingAndTrainingReads_StayWithinTheirCeiling(int rows)
    {
        var counter = new CommandCounter();
        await using var app = await TrainingApp.StartAsync(
            postgres, new TrainingAppOptions { FakeClock = true, ConfigureServices = counter.Watch });
        var owner = await app.LoginAsync();
        var guest = await app.NewGuestAsync("Alice", permissions: null, ipSuffix: 41);
        await SeedShoppingAsync(app, owner, rows);
        await SeedTrainingAsync(app, owner, rows);

        var measures = new Measures(counter);
        Task Read(string url, int ceiling) =>
            measures.AddAsync("GET " + url, ceiling, () => app.SendAsync(HttpMethod.Get, url, bearer: owner.AccessToken));

        var secret = owner.RefreshSecret;
        await measures.AddAsync("POST " + IdentityUrl + "/auth/refresh", 6, async () =>
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, IdentityUrl + "/auth/refresh");
            request.Headers.Add(IdentityApp.ClientHeader, "web");
            request.Headers.Add("Cookie", "uo_rt=" + secret);
            var response = await app.Client.SendAsync(request, Ct);
            secret = IdentityApp.Cookies(response).Single(c => c.Name == "uo_rt").Value;
            return response;
        });
        await Read(IdentityUrl + "/me", 1);
        await measures.AddAsync(
            "GET " + IdentityUrl + "/me (convidado, permissões fora do cache)",
            2,
            () => app.SendAsync(HttpMethod.Get, IdentityUrl + "/me", bearer: guest.Login.AccessToken),
            async () =>
            {
                // Andar o relógio acorda serviços de fundo que leem o banco: a pausa os deixa terminar antes da medida.
                app.Time!.Advance(PastTheCache);
                await Task.Delay(300, Ct);
            });

        // O relógio andou: a primeira chamada de cada rota (descartada) enche de novo os caches do dono.
        await Read(IdentityUrl + "/me/preferences", 1);
        await Read(IdentityUrl + "/me/install-hint", 1);
        await Read(ShoppingClient.Base + "/changes?after=0", 1);
        await Read(ShoppingClient.Base + "/group", 1);
        await Read(ShoppingClient.Base + "/group/people", 3);
        await Read(ShoppingClient.Base + "/group/invites", 2);

        // O catálogo confere a versão da semente antes da lista.
        await Read("/api/v1/training/exercises", 2);
        foreach (var resource in new[]
        {
            "routines", "program", "sessions", "sets", "goals", "calendar-entries", "body/entries", "body/profile", "foods", "meals",
        })
        {
            await Read("/api/v1/training/" + resource, 1);
        }

        measures.Check();
    }

    [Theory]
    [InlineData(1)]
    [InlineData(20)]
    public async Task TheTvReads_StayWithinTheirCeiling(int rows)
    {
        var counter = new CommandCounter();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { ConfigureServices = counter.Watch });
        var tvId = await SeedTvsAsync(app, rows);

        var measures = new Measures(counter);
        Task Read(string path, int ceiling) => measures.AddAsync("GET " + TvUrl + path, ceiling, () => app.GetAsync(TvUrl + path));

        await Read("/tvs", 2);
        await Read("/permission", 2);
        await Read("/config", 3);
        await Read("/config/agent", 3);
        await measures.AddAsync("GET " + TvUrl + "/layout?tvId=", 3, () => app.GetAsync($"{TvUrl}/layout?tvId={tvId}"));
        await measures.AddAsync("GET " + TvUrl + "/state?tvId=", 2, () => app.GetAsync($"{TvUrl}/state?tvId={tvId}"));
        await measures.AddAsync("GET " + TvUrl + "/shortcuts?tvId=", 3, () => app.GetAsync($"{TvUrl}/shortcuts?tvId={tvId}"));

        measures.Check();
    }

    /// <summary>A conta com um computador dela e <paramref name="rows"/> compartilhados com ela, cada um com uma TV salva.</summary>
    [Theory]
    [InlineData(1)]
    [InlineData(20)]
    public async Task ThePcListOfAnAccountWithSharedPcs_StaysWithinItsCeiling(int rows)
    {
        var counter = new CommandCounter();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { ConfigureServices = counter.Watch });
        var person = await TvSharedPc.PersonAsync(app, "Alice", 43);
        await SeedSharedPcsAsync(app, person.UserId, rows);
        var bearer = person.Login.AccessToken;

        using (var response = await app.GetAsync(TvSharedPc.ListUrl, bearer))
        {
            var pcs = (await TvApp.JsonAsync(response)).GetProperty("agents").EnumerateArray().ToList();
            pcs.Select(pc => pc.GetProperty("shared").GetBoolean()).Should().Equal([false, .. Enumerable.Repeat(true, rows)]);
        }

        // A permissão do módulo PC sai do cache que a autorização da própria rota acabou de encher: não soma comando.
        var measures = new Measures(counter);
        await measures.AddAsync("GET " + TvSharedPc.ListUrl, 3, () => app.GetAsync(TvSharedPc.ListUrl, bearer));
        measures.Check();
    }

    /// <summary>
    /// A lista responde o dono e a TV que a conta abre pela mesma regra das rotas de uma TV só: a própria, a compartilhada, a
    /// sem computador e a escolhida.
    /// </summary>
    [Fact]
    public async Task TheTvList_NamesTheOwnerAndTheOneTheAccountOpens()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var own = await SeedTvsAsync(app, rows: 3);
        var guest = await app.NewGuestAsync("Alice", TvModule, 42);
        Guid shared, withoutPc;
        await using (var db = app.Db())
        {
            shared = await db.Tvs.Where(t => t.AgentSlug == "pc-1").Select(t => t.Id).SingleAsync(Ct);
            var registered = ConfiguredTv.CreateWithoutPc("AAA", "samsung", new string('a', 64), guest.UserId, app.Time.GetUtcNow());
            withoutPc = registered.Id;
            db.Tvs.Add(registered);
            db.TvMembers.Add(TvMember.Create(own, guest.UserId, app.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        async Task<List<(Guid Id, bool Owner, bool Opens, bool NamesPc)>> ListAsync(string? bearer)
        {
            using var response = await app.GetAsync(TvUrl + "/tvs", bearer);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().Select(tv => (
                tv.GetProperty("id").GetGuid(),
                tv.GetProperty("isOwner").GetBoolean(),
                tv.GetProperty("isAccountDefault").GetBoolean(),
                tv.TryGetProperty("agentSlug", out var pc) && pc.GetString() is not null))];
        }

        // O dono: a TV padrão primeiro, e o computador só na que é dele.
        var ownerList = await ListAsync("");
        ownerList.Should().HaveCount(3);
        ownerList[0].Should().Be((own, true, true, true));
        ownerList.Skip(1).Should().OnlyContain(tv => !tv.Owner && !tv.Opens && !tv.NamesPc);

        // A convidada: a padrão é compartilhada; a que ela cadastrou sem computador é dela.
        (await ListAsync(guest.Login.AccessToken)).Should().Equal((own, false, true, false), (withoutPc, true, false, false));

        // A escolha da conta vale mais que a padrão, e a ordem da lista não muda.
        using (var chosen = await app.SendAsync(HttpMethod.Put, $"{TvUrl}/tvs/{shared}/default"))
        {
            chosen.IsSuccessStatusCode.Should().BeTrue();
        }

        var afterChoice = await ListAsync("");
        afterChoice.Select(tv => tv.Id).Should().Equal(ownerList.Select(tv => tv.Id));
        afterChoice.Single(tv => tv.Opens).Id.Should().Be(shared);
    }

    /// <summary>A TV do computador do dono com <paramref name="rows"/> atalhos, e outras compartilhadas com ele até somar <paramref name="rows"/>.</summary>
    private static async Task<Guid> SeedTvsAsync(TvApp app, int rows)
    {
        var now = app.Time.GetUtcNow();
        var ownerId = TrainingApp.UserIdOf(app.Login);
        await using var db = app.Db();
        var own = await db.Tvs.Where(t => t.AgentSlug == TvApp.AgentSlug).Select(t => t.Id).SingleAsync(Ct);
        db.Shortcuts.AddRange(Enumerable.Range(0, rows).Select(i => Shortcut.Create(own, $"com.exemplo.app{i}", $"App {i}", i, now)));
        for (var i = 1; i < rows; i++)
        {
            var tv = ConfiguredTv.Create($"TV {i}", $"pc-{i}", isDefault: false, Guid.NewGuid(), now);
            db.Tvs.Add(tv);
            db.TvMembers.Add(TvMember.Create(tv.Id, ownerId, now));
        }

        await db.SaveChangesAsync(Ct);
        return own;
    }

    /// <summary>Um computador da conta e, mais antigos que ele, <paramref name="rows"/> de outra conta compartilhados com ela.</summary>
    private static async Task SeedSharedPcsAsync(TvApp app, Guid userId, int rows)
    {
        var now = app.Time.GetUtcNow();
        var owner = Guid.NewGuid();
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        await using var db = app.Db();
        devices.Agents.Add(Agent.Create(Guid.CreateVersion7(), "pc-own", "PC", "windows", userId, now));
        for (var i = 0; i < rows; i++)
        {
            var pc = Agent.Create(Guid.CreateVersion7(), $"pc-shared-{i}", $"PC {i}", "windows", owner, now.AddMinutes(-i - 1));
            devices.Agents.Add(pc);
            devices.PcMembers.Add(PcMember.Create(pc.Id, userId, PcMemberScopes.Control, owner, now));
            db.Tvs.Add(ConfiguredTv.Create($"TV {i}", pc.Slug, isDefault: false, owner, now));
        }

        await devices.SaveChangesAsync(Ct);
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>Mudanças e pessoas do grupo: <paramref name="rows"/> de cada.</summary>
    private static async Task SeedShoppingAsync(TrainingApp app, LoggedIn owner, int rows)
    {
        var shopping = new ShoppingClient(app, owner.AccessToken);
        var groupId = await shopping.GroupIdAsync();
        for (var i = 0; i < rows; i++)
        {
            await shopping.NewProductAsync($"Produto {i}");
        }

        await using var db = TrainingApp.CreateShoppingContext(app.Database.OwnerConnection);
        for (var i = 1; i < rows; i++)
        {
            db.Members.Add(new ShoppingMember { GroupId = groupId, UserId = Guid.NewGuid(), CreatedAt = app.Time!.GetUtcNow() });
        }

        await db.SaveChangesAsync(Ct);
    }

    private static async Task SeedTrainingAsync(TrainingApp app, LoggedIn owner, int rows)
    {
        // A primeira leitura carrega o catálogo, de onde vem o exercício das séries e das rotinas.
        using (var catalog = await app.PullResourceAsync(owner, "exercises"))
        {
            catalog.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var userId = TrainingApp.UserIdOf(owner);
        var now = app.Time!.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        var exerciseId = SessionHelpers.CatalogId();
        await using var db = app.Db();
        db.Add(BodyHelpers.NewProfile(userId, now));
        db.Add(GoalHelpers.NewGoal(userId, updatedAt: now));
        for (var i = 0; i < rows; i++)
        {
            var session = new Session
            {
                Id = Guid.CreateVersion7(), UserId = userId, StartedAt = now.AddDays(-i - 1), FinishedAt = now.AddDays(-i - 1).AddHours(1),
                DeviceId = "aparelho-a", CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            };
            db.Add(session);
            db.Add(new SessionSet
            {
                Id = Guid.CreateVersion7(), UserId = userId, SessionId = session.Id, ExerciseId = exerciseId, WeightKg = 80m, Reps = 8,
                CompletedAt = session.StartedAt, CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            });
            var routine = new Routine
            {
                Id = Guid.CreateVersion7(), UserId = userId, Name = $"Treino {i}", Position = i, CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            };
            routine.Items.Add(new RoutineItem
            {
                Id = Guid.CreateVersion7(), RoutineId = routine.Id, ExerciseId = exerciseId, TargetSets = 3, RepMin = 8, RepMax = 12, RestSeconds = 90,
            });
            db.Add(routine);
            db.Add(new CalendarEntry
            {
                Id = Guid.CreateVersion7(), UserId = userId, Day = today.AddDays(-i), Absent = true, CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            });
            db.Add(BodyHelpers.NewEntry(userId, updatedAt: now, measuredOn: today.AddDays(-i)));
            db.Add(new Food
            {
                Id = Guid.CreateVersion7(), OwnerUserId = userId, Name = $"Alimento {i}", CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            });
            db.Add(new MealEntry
            {
                Id = Guid.CreateVersion7(), UserId = userId, EatenOn = today, FoodName = $"Alimento {i}", Grams = 100m,
                CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            });
        }

        await db.SaveChangesAsync(Ct);
    }
}
