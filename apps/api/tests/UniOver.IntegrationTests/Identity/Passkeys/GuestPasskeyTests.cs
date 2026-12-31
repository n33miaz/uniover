using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Passkeys;

/// <summary>
/// A conta convidada cuida das próprias passkeys e confirma com elas só a lista fechada (ADR 0042). Tudo o que continua do
/// administrador é recusado nos dois pontos: nas rotas de confirmação e na política de cada ação.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class GuestPasskeyTests(PostgresFixture postgres)
{
    private const string PasskeysRoute = "/api/v1/identity/passkeys";
    private const string OptionsRoute = "/api/v1/identity/step-up/options";

    public static TheoryData<string> OpenActions => [.. GuestPasskeyActions.All];

    public static TheoryData<string> ClosedActions => [.. PasskeyApp.OwnerOnlyActions];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string PasskeyUrl(Guid id) => $"{PasskeysRoute}/{id}";

    /// <summary>Um alvo novo para as ações confirmadas para um alvo (<see cref="StepUpActions.NeedsTarget"/>); nulo nas outras.</summary>
    private static Guid? TargetFor(string action) => StepUpActions.NeedsTarget(action) ? Guid.NewGuid() : null;

    private async Task<(PasskeyApp App, GuestSession Guest, VirtualAuthenticator Authenticator, Guid PasskeyId)> StartAsync()
    {
        var app = await PasskeyApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        var authenticator = new VirtualAuthenticator();
        var created = await app.RegisterAsync(guest.Login, authenticator, "Celular", guest.Password);
        return (app, guest, authenticator, created.GetProperty("id").GetGuid());
    }

    private static async Task BlockAsync(PasskeyApp app, Guid guestId, bool disabled)
    {
        var now = app.Time.GetUtcNow();
        await using var db = app.Db();
        var users = db.Users.Where(u => u.Id == guestId);
        _ = disabled
            ? await users.ExecuteUpdateAsync(s => s.SetProperty(u => u.DisabledAt, now), Ct)
            : await users.ExecuteUpdateAsync(s => s.SetProperty(u => u.PausedAt, now), Ct);
    }

    [Fact]
    public async Task Guest_ListsAndRenamesOnlyTheirOwnPasskeys()
    {
        var (app, guest, authenticator, id) = await StartAsync();
        await using var appScope = app;
        using var authScope = authenticator;
        var owner = await app.LoginAsync();
        using var ownerKey = new VirtualAuthenticator();
        var ownerId = (await app.RegisterAsync(owner, ownerKey)).GetProperty("id").GetGuid();
        var token = guest.Login.AccessToken;

        using var renamed = await app.SendAsync(HttpMethod.Patch, PasskeyUrl(id), new { name = "Telefone" }, token);
        using var notTheirs = await app.SendAsync(HttpMethod.Patch, PasskeyUrl(ownerId), new { name = "Invasor" }, token);
        (await app.ConfirmAsync(guest.Login, authenticator, StepUpActions.PasskeyRemove)).Dispose();
        using var removal = await app.SendAsync(HttpMethod.Delete, PasskeyUrl(ownerId), bearer: token);
        using var list = await app.SendAsync(HttpMethod.Get, PasskeysRoute, bearer: token);

        renamed.StatusCode.Should().Be(HttpStatusCode.OK);
        notTheirs.StatusCode.Should().Be(HttpStatusCode.NotFound);
        removal.StatusCode.Should().Be(HttpStatusCode.NotFound);
        var row = (await PasskeyApp.JsonAsync(list)).EnumerateArray().Should().ContainSingle().Subject;
        row.GetProperty("id").GetGuid().Should().Be(id);
        row.GetProperty("name").GetString().Should().Be("Telefone");
    }

    [Fact]
    public async Task Registration_StillNeedsTheGuestPassword()
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());

        using var response = await app.SendAsync(
            HttpMethod.Post, PasskeysRoute + "/registration/options", new { password = "senha-errada" }, guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await PasskeyApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/invalid-password");
    }

    [Theory]
    [MemberData(nameof(OpenActions))]
    public async Task OpenAction_IsConfirmedWithThePasskey_AndOnlyWithIt(string action)
    {
        var (app, guest, authenticator, _) = await StartAsync();
        await using var appScope = app;
        using var authScope = authenticator;
        var target = TargetFor(action);
        var route = PasskeyApp.StepUpRoute(action, target);

        using var before = await app.CallDangerousAsync(guest.Login, route);
        using var withPassword = await app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/step-up/password", new { action, password = guest.Password }, guest.Login.AccessToken);
        using var confirmed = await app.ConfirmAsync(guest.Login, authenticator, action, target);
        // Antes do alvo certo: nas ações de uso único o pedido aceito gasta a confirmação.
        if (target is not null)
        {
            using var otherTarget = await app.CallDangerousAsync(guest.Login, PasskeyApp.StepUpRoute(action, Guid.NewGuid()));
            otherTarget.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var after = await app.CallDangerousAsync(guest.Login, route);

        before.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        // Só a política da própria rota responde com o código; com alvo, quem decide a resposta é o módulo dono da ação.
        if (target is null)
        {
            (await PasskeyApp.JsonAsync(before)).GetProperty("code").GetString().Should().Be("step_up_required");
        }

        withPassword.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        confirmed.StatusCode.Should().Be(HttpStatusCode.OK);
        after.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [MemberData(nameof(ClosedActions))]
    public async Task ClosedAction_IsRefusedByTheConfirmationRoutes_AndByThePolicy(string action)
    {
        var (app, guest, authenticator, _) = await StartAsync();
        await using var appScope = app;
        using var authScope = authenticator;

        using var options = await app.SendAsync(HttpMethod.Post, OptionsRoute, new { action }, guest.Login.AccessToken);
        options.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PasskeyApp.JsonAsync(options)).GetProperty("errors").TryGetProperty("action", out _).Should().BeTrue();

        // Um desafio da ação fechada que já existisse (aqui, trocado no banco) também não vira confirmação.
        var (challengeId, assertion) = await app.BeginStepUpAsync(guest.Login, StepUpActions.PasskeyRemove);
        await using var db = app.Db();
        await db.WebAuthnChallenges.Where(c => c.Id == challengeId).ExecuteUpdateAsync(s => s.SetProperty(c => c.Action, action), Ct);
        using var complete = await app.CompleteStepUpRawAsync(guest.Login, challengeId, authenticator.CreateAssertion(assertion));
        complete.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await PasskeyApp.JsonAsync(complete)).GetProperty("type").GetString().Should().EndWith("/step-up-failed");
        (await db.StepUpConfirmations.CountAsync(Ct)).Should().Be(0);
        (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.StepUpFailed && a.Detail == action + "|account", Ct)).Should().Be(1);

        // E uma confirmação gravada por outro caminho não abre a política: a recusa dela não depende das rotas.
        var session = await db.RefreshTokens.Where(t => t.UserId == guest.UserId).Select(t => t.FamilyId).FirstAsync(Ct);
        db.StepUpConfirmations.Add(
            StepUpConfirmation.Create(guest.UserId, session, action, app.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
        using var policy = await app.CallDangerousAsync(guest.Login, PasskeyApp.StepUpRoute(action));
        policy.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Theory]
    [MemberData(nameof(ClosedActions))]
    public async Task ClosedAction_IsAPlain403_WithOrWithoutAnotherConfirmation(string action)
    {
        var (app, guest, authenticator, _) = await StartAsync();
        await using var appScope = app;
        using var authScope = authenticator;
        var route = PasskeyApp.StepUpRoute(action);

        using var unconfirmed = await app.CallDangerousAsync(guest.Login, route);
        using var confirmed = await app.ConfirmAsync(guest.Login, authenticator, StepUpActions.PasskeyRemove);
        using var afterAnother = await app.CallDangerousAsync(guest.Login, route);

        confirmed.StatusCode.Should().Be(HttpStatusCode.OK);
        await AssertPlainForbiddenAsync(unconfirmed, action);
        await AssertPlainForbiddenAsync(afterAnother, action);
    }

    [Fact]
    public async Task MissingPermission_IsAPlain403_EvenWithoutTheConfirmation()
    {
        var (app, guest, authenticator, _) = await StartAsync();
        await using var appScope = app;
        using var authScope = authenticator;

        using var response = await app.CallDangerousAsync(guest.Login, PasskeyApp.PermissionStepUpRoute);

        await AssertPlainForbiddenAsync(response, GuestPasskeyActions.PcUnlock);
    }

    private static async Task AssertPlainForbiddenAsync(HttpResponseMessage response, string action)
    {
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var body = await response.Content.ReadAsStringAsync(Ct);
        body.Should().NotContain("step_up_required").And.NotContain("step-up-required").And.NotContain(action);
    }

    [Theory]
    [InlineData(GuestStepUpActions.PairSelf)]
    [InlineData(PasskeyApp.DangerousAction)]
    public async Task AnyActionOutsideTheList_IsRefused(string action)
    {
        var (app, guest, authenticator, _) = await StartAsync();
        await using var appScope = app;
        using var authScope = authenticator;

        using var options = await app.SendAsync(HttpMethod.Post, OptionsRoute, new { action }, guest.Login.AccessToken);

        options.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task LosingTheOnlyPasskey_IsSolvedWithThePassword_AndTheLastOneStays()
    {
        var (app, guest, lost, lostId) = await StartAsync();
        await using var appScope = app;
        using var lostScope = lost;
        using var replacement = new VirtualAuthenticator();
        var newId = (await app.RegisterAsync(guest.Login, replacement, "Novo", guest.Password)).GetProperty("id").GetGuid();
        var token = guest.Login.AccessToken;

        using var unconfirmed = await app.SendAsync(HttpMethod.Delete, PasskeyUrl(lostId), bearer: token);
        using var confirmed = await app.ConfirmAsync(guest.Login, replacement, StepUpActions.PasskeyRemove);
        using var removed = await app.SendAsync(HttpMethod.Delete, PasskeyUrl(lostId), bearer: token);
        using var last = await app.SendAsync(HttpMethod.Delete, PasskeyUrl(newId), bearer: token);

        unconfirmed.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        confirmed.StatusCode.Should().Be(HttpStatusCode.OK);
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        last.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var db = app.Db();
        (await db.Passkeys.SingleAsync(p => p.UserId == guest.UserId, Ct)).Id.Should().Be(newId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PausedOrDisabledGuest_GetsNothing(bool disabled)
    {
        var (app, guest, authenticator, id) = await StartAsync();
        await using var appScope = app;
        using var authScope = authenticator;
        var token = guest.Login.AccessToken;
        var (registrationId, registration) = await app.BeginRegistrationAsync(guest.Login, guest.Password);
        var (challengeId, assertion) = await app.BeginStepUpAsync(guest.Login, StepUpActions.PcUnlock);

        // Bloqueada direto no banco, como por outra instância: a sessão e a resposta guardada em memória ainda valem aqui, e
        // mesmo assim nada é cadastrado nem confirmado.
        await BlockAsync(app, guest.UserId, disabled);
        using var second = new VirtualAuthenticator();
        using var begin = await app.SendAsync(
            HttpMethod.Post, PasskeysRoute + "/registration/options", new { password = guest.Password }, token);
        using var register = await app.CompleteRegistrationRawAsync(guest.Login, registrationId, second.CreateAttestation(registration));
        using var options = await app.SendAsync(HttpMethod.Post, OptionsRoute, new { action = StepUpActions.PcUnlock }, token);
        using var complete = await app.CompleteStepUpRawAsync(guest.Login, challengeId, authenticator.CreateAssertion(assertion));

        begin.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        register.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        options.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        complete.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        // Passado o prazo da resposta guardada, a política fecha todas as rotas, mesmo com a sessão aberta e confirmada.
        app.Time.Advance(TimeSpan.FromSeconds(31));
        await using var db = app.Db();
        var session = await db.RefreshTokens.Where(t => t.UserId == guest.UserId).Select(t => t.FamilyId).FirstAsync(Ct);
        var targets = GuestPasskeyActions.All.ToDictionary(a => a, TargetFor);
        db.StepUpConfirmations.AddRange(targets.Select(
            t => StepUpConfirmation.Create(guest.UserId, session, t.Key, app.Time.GetUtcNow(), TimeSpan.FromMinutes(5), t.Value)));
        await db.SaveChangesAsync(Ct);
        var calls = new List<(HttpMethod Method, string Url, object? Body)>
        {
            (HttpMethod.Get, PasskeysRoute, null),
            (HttpMethod.Patch, PasskeyUrl(id), new { name = "Outro" }),
            (HttpMethod.Delete, PasskeyUrl(id), null),
            (HttpMethod.Post, PasskeysRoute + "/registration/options", new { password = guest.Password }),
            (HttpMethod.Post, PasskeysRoute + "/registration/complete", new { }),
            (HttpMethod.Post, OptionsRoute, new { action = StepUpActions.PcUnlock }),
            (HttpMethod.Post, "/api/v1/identity/step-up/complete", new { }),
        };
        calls.AddRange(targets.Select(t => (HttpMethod.Post, PasskeyApp.StepUpRoute(t.Key, t.Value), (object?)null)));
        foreach (var (method, url, body) in calls)
        {
            using var response = await app.SendAsync(method, url, body, token);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{method} {url}");
        }

        (await db.Passkeys.CountAsync(p => p.UserId == guest.UserId, Ct)).Should().Be(1);
    }
}
