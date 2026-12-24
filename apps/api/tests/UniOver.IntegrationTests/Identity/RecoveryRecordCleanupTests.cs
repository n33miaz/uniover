using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using NpgsqlTypes;
using UniOver.BuildingBlocks.Persistence;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.PasswordRecovery;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

/// <summary>
/// A limpeza apaga o link de redefinição e o cadastro de autenticador pendente vencidos há mais de 1 dia, e nunca o que é da
/// última hora (o limite de pedidos conta essas linhas) nem um autenticador ativado, por mais antigo que seja o vencimento.
/// Roda com o papel da aplicação (sem DDL) para provar que o DELETE é permitido a ele.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class RecoveryRecordCleanupTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task DeletesOnlyLinksExpiredBeyondTheRetention_AndTheValidOneStillWorks()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var userId = await UserIdAsync(app);
        var expiredLong = await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromDays(3));
        var usedLong = await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromDays(2), usedAgo: TimeSpan.FromDays(2) - TimeSpan.FromMinutes(5));
        var expiredHourAgo = await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromMinutes(80));
        var lastHourUsed = await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromMinutes(59), usedAgo: TimeSpan.FromMinutes(50));

        var (token, hash) = SecretTokens.Generate();
        await using (var db = app.Db())
        {
            db.PasswordResetTokens.Add(PasswordResetToken.Create(userId, hash, app.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        await using var runtime = IdentityApp.CreateContext(app.Database.RuntimeConnection);
        var removed = await RecoveryRecordCleanup.RunAsync(runtime, app.Time, Ct);

        removed.Should().Be(2);
        var left = await LinkIdsAsync(app);
        left.Should().NotContain([expiredLong, usedLong]);
        left.Should().Contain([expiredHourAgo, lastHourUsed], "o vencido há uma hora e o da última hora ficam");
        left.Should().HaveCount(3);

        // O link ainda válido segue funcionando depois da limpeza.
        using var reset = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/password/reset",
            new { token, newPassword = IdentityApp.NewPassword() });
        reset.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task RowsOfTheLastHourStay_SoTheRequestLimitStillCountsThem()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var userId = await UserIdAsync(app);

        // Três pedidos da última hora, em todos os estados: vencido, usado e válido.
        await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromMinutes(55));
        await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromMinutes(40), usedAgo: TimeSpan.FromMinutes(39));
        await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromMinutes(5));

        await using var runtime = IdentityApp.CreateContext(app.Database.RuntimeConnection);
        (await RecoveryRecordCleanup.RunAsync(runtime, app.Time, Ct)).Should().Be(0);

        await using var db = app.Db();
        var hourAgo = app.Time.GetUtcNow().AddHours(-1);
        (await db.PasswordResetTokens.CountAsync(t => t.UserId == userId && t.CreatedAt > hourAgo, Ct)).Should().Be(3);
    }

    [Fact]
    public async Task DeletesAnUnfinishedEnrolmentOlderThanTheRetention()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var userId = await UserIdAsync(app);
        await InsertFactorAsync(app, userId, createdAgo: TimeSpan.FromDays(2), activatedAgo: null);

        await using var runtime = IdentityApp.CreateContext(app.Database.RuntimeConnection);
        var removed = await RecoveryRecordCleanup.RunAsync(runtime, app.Time, Ct);

        removed.Should().Be(1);
        await using var db = app.Db();
        (await db.TotpFactors.AnyAsync(Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task KeepsAnUnfinishedEnrolmentWithinTheRetention()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var userId = await UserIdAsync(app);
        await InsertFactorAsync(app, userId, createdAgo: TimeSpan.FromHours(20), activatedAgo: null);

        await using var runtime = IdentityApp.CreateContext(app.Database.RuntimeConnection);
        (await RecoveryRecordCleanup.RunAsync(runtime, app.Time, Ct)).Should().Be(0);

        await using var db = app.Db();
        (await db.TotpFactors.CountAsync(Ct)).Should().Be(1);
    }

    [Fact]
    public async Task NeverDeletesAnActivatedAuthenticator_HoweverOldItsExpiresAtIs()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var userId = await UserIdAsync(app);
        var secret = await InsertFactorAsync(app, userId, createdAgo: TimeSpan.FromDays(400), activatedAgo: TimeSpan.FromDays(400) - TimeSpan.FromMinutes(2));

        await using var runtime = IdentityApp.CreateContext(app.Database.RuntimeConnection);
        (await RecoveryRecordCleanup.RunAsync(runtime, app.Time, Ct)).Should().Be(0);

        await using var db = app.Db();
        var factor = await db.TotpFactors.SingleAsync(Ct);
        factor.UserId.Should().Be(userId);
        factor.IsActive.Should().BeTrue();
        factor.EncryptedSecret.Should().Equal(secret);
    }

    [Fact]
    public async Task TheDailyRetentionServiceRunsIt_WithoutANewTimer()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var userId = await UserIdAsync(app);
        var old = await InsertLinkAsync(app, userId, createdAgo: TimeSpan.FromDays(5));

        var results = await app.Services.GetRequiredService<AuditPurgeService>().RunOnceAsync(Ct);

        results.Should().Contain(r => r.Name == RecoveryRecordCleanup.JobName && r.Removed == 1 && r.Succeeded);
        (await LinkIdsAsync(app)).Should().NotContain(old);
    }

    private static async Task<Guid> UserIdAsync(IdentityApp app)
    {
        await using var db = app.Db();
        return await db.Users.Select(u => u.Id).SingleAsync(Ct);
    }

    private static async Task<List<Guid>> LinkIdsAsync(IdentityApp app)
    {
        await using var db = app.Db();
        return await db.PasswordResetTokens.Select(t => t.Id).ToListAsync(Ct);
    }

    // Um link vale 20 minutos a partir da criação, como em PasswordResetToken.Create.
    private static async Task<Guid> InsertLinkAsync(IdentityApp app, Guid userId, TimeSpan createdAgo, TimeSpan? usedAgo = null)
    {
        var now = app.Time.GetUtcNow();
        var id = Guid.NewGuid();
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            "INSERT INTO identity.password_reset_tokens (id, user_id, token_hash, created_at, expires_at, used_at) "
            + "VALUES (@id, @user, @hash, @created, @expires, @used)",
            connection);
        command.Parameters.AddWithValue("id", id);
        command.Parameters.AddWithValue("user", userId);
        command.Parameters.Add(new NpgsqlParameter("hash", NpgsqlDbType.Bytea) { Value = Guid.NewGuid().ToByteArray() });
        command.Parameters.AddWithValue("created", now - createdAgo);
        command.Parameters.AddWithValue("expires", now - createdAgo + TimeSpan.FromMinutes(20));
        command.Parameters.Add(new NpgsqlParameter("used", NpgsqlDbType.TimestampTz) { Value = usedAgo is { } u ? now - u : DBNull.Value });
        await command.ExecuteNonQueryAsync(Ct);
        return id;
    }

    // Um cadastro vale 10 minutos a partir da criação, como em TotpFactor.Pending; o vencimento não muda ao ativar.
    private static async Task<byte[]> InsertFactorAsync(IdentityApp app, Guid userId, TimeSpan createdAgo, TimeSpan? activatedAgo)
    {
        var now = app.Time.GetUtcNow();
        var secret = Guid.NewGuid().ToByteArray();
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            "INSERT INTO identity.totp_factors (user_id, encrypted_secret, created_at, expires_at, activated_at, last_accepted_step) "
            + "VALUES (@user, @secret, @created, @expires, @activated, @step)",
            connection);
        command.Parameters.AddWithValue("user", userId);
        command.Parameters.Add(new NpgsqlParameter("secret", NpgsqlDbType.Bytea) { Value = secret });
        command.Parameters.AddWithValue("created", now - createdAgo);
        command.Parameters.AddWithValue("expires", now - createdAgo + TimeSpan.FromMinutes(10));
        command.Parameters.Add(new NpgsqlParameter("activated", NpgsqlDbType.TimestampTz) { Value = activatedAgo is { } a ? now - a : DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter("step", NpgsqlDbType.Bigint) { Value = activatedAgo is null ? DBNull.Value : 1L });
        await command.ExecuteNonQueryAsync(Ct);
        return secret;
    }
}
