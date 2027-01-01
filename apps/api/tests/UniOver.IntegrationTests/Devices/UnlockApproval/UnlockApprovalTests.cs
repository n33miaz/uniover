using System.Data.Common;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using NSec.Cryptography;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.UnlockApproval;

/// <summary>
/// A aprovação para agir na tela de bloqueio (ADR 0041), com um agente simulado do outro lado. As chaves são criadas a
/// cada teste.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class UnlockApprovalTests(PostgresFixture postgres)
{
    private const string Capability = "pc.unlock.v1";
    private const string StepUpAction = "devices.pc-unlock";
    private const string Section = "Modules:Devices:UnlockApproval:";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Url(Guid agentId) => $"/api/v1/devices/agents/{agentId}/unlock-approval";

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static string NewSeed() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private static string NewCode() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));

    private static PublicKey PublicOf(string seed)
    {
        using var key = Key.Import(SignatureAlgorithm.Ed25519, Convert.FromBase64String(seed), KeyBlobFormat.RawPrivateKey);
        return key.PublicKey;
    }

    private static string IdOf(string seed) => UnlockSigningKey.IdOf(PublicOf(seed).Export(KeyBlobFormat.RawPublicKey));

    private async Task<TransportApp> StartAsync(string? seed, string? previous = null, bool enabled = true, params (string Key, string Value)[] more)
    {
        var settings = new Dictionary<string, string?>
        {
            [Section + "Enabled"] = enabled ? "true" : "false",
            [Section + "SigningKey"] = seed ?? "",
            [Section + "PreviousSigningKey"] = previous ?? "",
        };
        foreach (var (key, value) in more)
        {
            settings[Section + key] = value;
        }

        var step = new ClockStepAfterUnlockLine();
        var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { CommandInterceptor = step, ExtraSettings = settings });
        step.Time = app.App.Time;
        return app;
    }

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, PairedAgent? paired = null, params string[] capabilities)
    {
        var target = paired ?? app.Agent;
        var before = app.Presence.Get(target.Slug)?.SessionId;
        var agent = await FakeAgent.ConnectAsync(app.Server, target.Slug, target.Token);
        await agent.SendHelloAsync("1.2.3", capabilities.Length == 0 ? [Capability] : capabilities);

        // Só o hello desta conexão conta: o de uma anterior ainda pode estar na presença.
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(target.Slug) is { HelloAt: not null } info && info.SessionId != before, "hello processado");
        return agent;
    }

    private static async Task<VirtualAuthenticator> PasskeyAsync(TransportApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.App.RegisterPasskeyAsync(app.Login, authenticator);
        return authenticator;
    }

    private static Task ConfirmAsync(TransportApp app, VirtualAuthenticator authenticator) =>
        app.App.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);

    private static Task<HttpResponseMessage> ApproveAsync(TransportApp app, Guid? agentId = null, string? bearer = null) =>
        app.App.SendAsync(HttpMethod.Post, Url(agentId ?? app.Agent.Id), bearer: bearer ?? app.Login.AccessToken);

    private static JsonObject CodesBody(string requestId, string[] keyIds, string[] codes, uint session = 2) => new()
    {
        ["requestId"] = requestId,
        ["session"] = session,
        ["keyIds"] = new JsonArray([.. keyIds.Select(k => (JsonNode)k)]),
        ["codes"] = new JsonArray([.. codes.Select(c => (JsonNode)c)]),
    };

    private static JsonObject FailedResult() => new()
    {
        ["ok"] = false,
        ["error"] = new JsonObject { ["code"] = "unlock_unavailable", ["message"] = "texto livre do agente" },
    };

    /// <summary>Recebe a mensagem do tipo esperado, manda a resposta (se houver) e o resultado do comando.</summary>
    private static async Task<JsonElement> AnswerAsync(FakeAgent agent, string expected, string? type, Func<string, JsonObject>? body, bool ok = true)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        command.GetProperty("type").GetString().Should().Be(expected);
        var id = command.GetProperty("id").GetGuid();
        if (type is not null)
        {
            await agent.SendTextAsync(agent.Envelope(type, body!(command.GetProperty("body").GetProperty("requestId").GetString()!), id));
        }

        await agent.SendTextAsync(agent.Envelope("command.result.v1", ok ? new JsonObject { ["ok"] = true } : FailedResult(), id));
        return command;
    }

    private static Task<JsonElement> AnswerCodesAsync(FakeAgent agent, string keyId, params string[] codes) =>
        AnswerAsync(agent, "pc.unlock.request.v1", "pc.unlock.codes.v1", id => CodesBody(id, [keyId], codes));

    private static Task<JsonElement> AnswerProofsAsync(FakeAgent agent, params bool[] accepted) =>
        AnswerAsync(agent, "pc.unlock.proofs.v1", "pc.unlock.result.v1", id => new JsonObject
        {
            ["requestId"] = id,
            ["accepted"] = new JsonArray([.. accepted.Select(a => (JsonNode)a)]),
        });

    private static async Task<string[]> AuditAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        var lines = await db.PairingAudit.Where(a => a.Event.StartsWith("pc_unlock")).OrderBy(a => a.OccurredAt)
            .Select(a => new { a.Event, a.OccurredAt }).ToArrayAsync(Ct);

        // Com o mesmo instante em duas linhas, a ordem dependeria do id, que não é sequencial no mesmo milissegundo.
        lines.Select(a => a.OccurredAt).Should().OnlyHaveUniqueItems("a ordem da trilha vem do instante de cada linha");
        return [.. lines.Select(a => a.Event)];
    }

    private static async Task<string> TypeAsync(HttpResponseMessage response) =>
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString()!.Split('/')[^1];

    /// <summary>O agente não pode ter recebido nada da aprovação: a próxima coisa que chega é um comando comum.</summary>
    private static async Task NothingWasSentAsync(TransportApp app, FakeAgent agent)
    {
        await SendCommonAsync(app, agent.Slug);
        (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("tv.key.v1");
    }

    private static async Task SendCommonAsync(TransportApp app, string slug) =>
        await app.Gateway.SendAsync(slug, new("tv.key.v1", JsonSerializer.SerializeToElement(TransportApp.TvKeyBody())), Ct);

    /// <summary>Um convidado com passkey que passa a ser quem pareou o PC do teste.</summary>
    private static async Task<(GuestSession Guest, VirtualAuthenticator Authenticator)> GuestOwnerAsync(
        TransportApp app, string permission = "module:pc")
    {
        var guest = await app.App.NewGuestAsync([permission]);
        var authenticator = new VirtualAuthenticator();
        await RegisterGuestPasskeyAsync(app, guest, authenticator);
        await SetOwnerAsync(app, guest.UserId);
        return (guest, authenticator);
    }

    private static async Task RegisterGuestPasskeyAsync(TransportApp app, GuestSession guest, VirtualAuthenticator authenticator)
    {
        const string route = "/api/v1/identity/passkeys/registration/";
        using var begin = await app.App.SendAsync(
            HttpMethod.Post, route + "options", new { password = guest.Password }, guest.Login.AccessToken);
        begin.StatusCode.Should().Be(HttpStatusCode.OK);
        var opened = await DevicesApp.JsonAsync(begin);
        var credential = authenticator.CreateAttestation(opened.GetProperty("options"));
        using var done = await app.App.SendAsync(
            HttpMethod.Post, route + "complete",
            new { challengeId = opened.GetProperty("challengeId").GetGuid(), name = "teste", credential }, guest.Login.AccessToken);
        done.StatusCode.Should().Be(HttpStatusCode.Created);
    }

    /// <summary>Desativa a conta que pareou o PC e passa do cache curto das permissões; o token de acesso segue válido.</summary>
    internal static async Task DisableOwnerAsync(TransportApp app)
    {
        await using var devices = app.App.Db();
        var owner = await devices.Agents.Where(a => a.Id == app.Agent.Id).Select(a => a.PairedBy).SingleAsync(Ct);
        await using var identity = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        var changed = await identity.Users.Where(u => u.Id == owner)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.DisabledAt, app.App.Time.GetUtcNow()), Ct);
        changed.Should().Be(1);
        app.App.Time.Advance(TimeSpan.FromMinutes(1));
    }

    private static bool IsAuditLine(DbCommand command, Func<string, bool> isEvent) =>
        command.CommandText.Contains("INSERT INTO devices.pairing_audit", StringComparison.OrdinalIgnoreCase)
        && command.Parameters.Cast<DbParameter>().Any(p => p.Value is string value && isEvent(value));

    /// <summary>O relógio anda depois de cada linha da aprovação, para a linha seguinte não ter o mesmo instante.</summary>
    private sealed class ClockStepAfterUnlockLine : DbCommandInterceptor
    {
        public FakeTimeProvider? Time { get; set; }

        public override ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            Step(command);
            return ValueTask.FromResult(result);
        }

        public override ValueTask<int> NonQueryExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            Step(command);
            return ValueTask.FromResult(result);
        }

        private void Step(DbCommand command)
        {
            if (IsAuditLine(command, e => e.StartsWith("pc_unlock_", StringComparison.Ordinal)))
            {
                Time?.Advance(TimeSpan.FromMilliseconds(1));
            }
        }
    }

    /// <summary>O banco falha só na gravação da linha da aprovação.</summary>
    private sealed class ApprovalLineFailure : DbCommandInterceptor
    {
        private int _hits;

        public int Hits => Volatile.Read(ref _hits);

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            FailOnApproval(command);
            return ValueTask.FromResult(result);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            FailOnApproval(command);
            return ValueTask.FromResult(result);
        }

        private void FailOnApproval(DbCommand command)
        {
            if (IsAuditLine(command, e => e == "pc_unlock_approved"))
            {
                Interlocked.Increment(ref _hits);
                throw new InvalidOperationException("falha simulada do banco");
            }
        }
    }

    internal static async Task SetOwnerAsync(TransportApp app, Guid userId)
    {
        await using var db = app.App.Db();
        await db.Agents.Where(a => a.Id == app.Agent.Id).ExecuteUpdateAsync(s => s.SetProperty(a => a.PairedBy, userId), Ct);
    }
}
