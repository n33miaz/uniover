using System.Diagnostics;
using System.Net.Http.Json;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity.Households;

internal sealed record Person(Guid UserId, string Email, string Token, Guid SessionId, string Password);

/// <summary>A module that offers these things, whoever asks: the holder of each one is in the key.</summary>
internal sealed class FakeThings(string module, params (Guid Holder, ShareableThing Thing)[] things) : IShareableThings
{
    public string ModulePermission => module;

    public Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default) =>
        Task.FromResult<IReadOnlyList<ShareableThing>>([.. things.Where(t => t.Holder == holderId).Select(t => t.Thing)]);
}

/// <summary>Accounts that already exist, signed in over HTTP, and the household routes as the app calls them.</summary>
internal sealed class HouseholdKit(PasskeyApp app) : IAsyncDisposable
{
    public const string Route = "/api/v1/identity/household";
    public const string InviteAction = "identity.household-invite";
    public const string ManageAction = "identity.household-manage";

    /// <summary>The body of an invite into the family, with no end.</summary>
    public static readonly object Forever = new { kind = HouseholdKinds.Family, length = "forever" };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public PasskeyApp App { get; } = app;

    public static Task<HouseholdKit> StartAsync(PostgresFixture postgres, params (string Name, string Value)[] settings) =>
        StartAsync(postgres, configure: null, database: null, settings);

    /// <param name="database">The database to use; null = one with only the tables of Identity, where no real module offers its things.</param>
    public static async Task<HouseholdKit> StartAsync(
        PostgresFixture postgres, Action<IServiceCollection>? configure, TestDatabase? database, params (string Name, string Value)[] settings) =>
        new(await PasskeyApp.StartAsync(postgres, new PasskeyAppOptions
        {
            ConfigureServices = services =>
            {
                if (database is null)
                {
                    services.RemoveAll<IShareableThings>();
                }

                configure?.Invoke(services);
            },
            Database = database,
            Extra = settings.ToDictionary(s => s.Name, s => (string?)s.Value),
        }));

    /// <summary>An account that is not a guest, with every household action already confirmed unless told otherwise.</summary>
    public async Task<Person> PersonAsync(string name, bool confirmed = true)
    {
        var person = await SignInAsync(name, User.Create);
        if (confirmed)
        {
            await ConfirmAsync(person);
        }

        return person;
    }

    /// <summary>An active guest account, signed in.</summary>
    public Task<Person> GuestAsync() => SignInAsync("Convidado", User.CreateGuest);

    private async Task<Person> SignInAsync(string name, Func<string, string, string, DateTimeOffset, User> create)
    {
        var email = $"{Guid.NewGuid():N}@uniover.test";
        var password = IdentityApp.NewPassword();
        var hash = App.Services.GetRequiredService<PasswordService>().Hash(password);
        var user = create(email, name, hash, App.Time.GetUtcNow());
        await using (var db = App.Db())
        {
            db.Users.Add(user);
            await db.SaveChangesAsync(Ct);
        }

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/identity/auth/login")
        {
            Content = JsonContent.Create(new { email, password }),
        };
        request.Headers.Add(IdentityApp.ClientHeader, "web");
        using var response = await App.Client.SendAsync(request, Ct);
        response.EnsureSuccessStatusCode();
        var token = (await PasskeyApp.JsonAsync(response)).GetProperty("accessToken").GetString()!;
        return new Person(user.Id, email, token, Guid.Parse(new JsonWebToken(token).GetClaim("sid").Value), password);
    }

    public async Task ConfirmAsync(Person person)
    {
        await using var db = App.Db();
        foreach (var action in new[] { InviteAction, ManageAction })
        {
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                person.UserId, person.SessionId, action, App.Time.GetUtcNow(), TimeSpan.FromDays(3)));
        }

        await db.SaveChangesAsync(Ct);
    }

    /// <summary>Returns once the request waits for a row another transaction holds.</summary>
    public async Task WaitForTheLockAsync(Task request)
    {
        await using var watch = App.Db();
        var elapsed = Stopwatch.StartNew();
        while (elapsed.Elapsed < TimeSpan.FromSeconds(20))
        {
            request.IsCompleted.Should().BeFalse("the request has to wait for the household");
            if (await watch.Database.SqlQuery<int>(
                $"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
                """).SingleAsync(Ct) > 0)
            {
                return;
            }

            await Task.Delay(20, Ct);
        }

        throw new TimeoutException("The request never waited for the household.");
    }

    public Task<HttpResponseMessage> SendAsync(string method, string path, Person? who, object? body = null) =>
        App.SendAsync(new HttpMethod(method), Route + path, body, who?.Token);

    public async Task<int> StatusAsync(string method, string path, Person? who, object? body = null)
    {
        using var response = await SendAsync(method, path, who, body);
        return (int)response.StatusCode;
    }

    public async Task<JsonElement> OkAsync(string method, string path, Person who, object? body = null)
    {
        using var response = await SendAsync(method, path, who, body);
        ((int)response.StatusCode).Should().Be(200, await response.Content.ReadAsStringAsync(Ct));
        return await PasskeyApp.JsonAsync(response);
    }

    public Task<JsonElement> CreateAsync(Person owner, string name = "Casa") => OkAsync("POST", "", owner, new { name });

    /// <param name="invite">What the invite says; null = into the family, with no end.</param>
    public async Task<(Guid Id, string Token)> InviteAsync(Person owner, object? invite = null)
    {
        var body = await OkAsync("POST", "/invites", owner, invite ?? Forever);
        return (body.GetProperty("id").GetGuid(), body.GetProperty("token").GetString()!);
    }

    public Task<int> AcceptAsync(Person? who, string? token) => StatusAsync("POST", "/invites/accept", who, new { token });

    public async Task JoinAsync(Person owner, Person member, object? invite = null) =>
        (await AcceptAsync(member, (await InviteAsync(owner, invite)).Token)).Should().Be(200);

    /// <summary>The household the person holds, or else the only one of someone else they are in.</summary>
    public async Task<JsonElement?> HouseholdAsync(Person who)
    {
        var all = await OkAsync("GET", "", who);
        return all.GetProperty("own") is { ValueKind: JsonValueKind.Object } own ? own
            : all.GetProperty("others").EnumerateArray().Select(h => (JsonElement?)h).SingleOrDefault();
    }

    public async Task<int> LeaveAsync(Person who, Guid? household = null) =>
        await StatusAsync("POST", $"/{household ?? (await HouseholdAsync(who))!.Value.GetProperty("id").GetGuid()}/leave", who);

    public async Task<IReadOnlyList<Guid>> MembersAsync(Person who) =>
        [.. (await HouseholdAsync(who))!.Value.GetProperty("members").EnumerateArray().Select(m => m.GetProperty("userId").GetGuid())];

    public ValueTask DisposeAsync() => App.DisposeAsync();
}
