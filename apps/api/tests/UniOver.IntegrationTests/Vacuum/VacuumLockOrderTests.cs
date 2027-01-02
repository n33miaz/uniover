using System.Net;
using AwesomeAssertions;
using Npgsql;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Host.Vacuum;

/// <summary>
/// Every delete of several rows of the PCs locks them in the order of the robot and then of the PC: two of them never wait for each other.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class VacuumLockOrderTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Removing_a_pc_locks_its_rows_in_order() =>
        await AssertOrderAsync("ready", (app, pc) =>
            app.SendAsync(HttpMethod.Post, $"/api/v1/devices/agents/{pc.Id}/revoke-own", new { }));

    [Fact]
    public async Task Removing_the_account_locks_its_rows_in_order() =>
        await AssertOrderAsync("ready", (app, _) =>
            app.App.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{app.Holder.UserId}/revoke", null, app.Transport.Login.AccessToken));

    [Fact]
    public async Task Forgetting_what_a_pc_erased_locks_its_rows_in_order() =>
        await AssertOrderAsync("removing", async (app, pc) =>
        {
            await app.ConnectAsync(pc);
            return new HttpResponseMessage(HttpStatusCode.OK);
        });

    /// <summary>
    /// The rows are written against their order, and the first one is held by somebody else: the delete has to wait for it with the second
    /// one still free.
    /// </summary>
    private async Task AssertOrderAsync(string state, Func<VacuumPcApp, PairedAgent, Task<HttpResponseMessage>> delete)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.PairAsync();
        var second = await app.AddRobotAsync(app.Holder, 'b');
        foreach (var robot in new[] { second, app.Robot })
        {
            await app.ExecuteAsync(
                $"INSERT INTO vacuum.carriers (robot_id, agent_slug, since, state) VALUES ({robot}, {pc.Slug}, now(), {state})");
        }

        await using var connection = new NpgsqlConnection(app.App.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var holding = await connection.BeginTransactionAsync(Ct);
        await LockAsync(connection, app.Robot, "FOR UPDATE");
        await using var asking = new NpgsqlCommand("SELECT pg_current_xact_id()::text", connection);
        var held = (string)(await asking.ExecuteScalarAsync(Ct))!;

        var deleting = delete(app, pc);
        await TransportApp.WaitUntilAsync(
            async () => await app.CountAsync($"pg_locks WHERE NOT granted AND transactionid::text = '{held}'") > 0, "the delete waits");
        await LockAsync(connection, second, "FOR UPDATE NOWAIT");
        await holding.CommitAsync(Ct);

        using var response = await deleting;
        response.IsSuccessStatusCode.Should().BeTrue();
        await TransportApp.WaitUntilAsync(async () => await app.CountAsync("vacuum.carriers") == 0, "the rows leave");
    }

    private static async Task LockAsync(NpgsqlConnection connection, Guid robot, string how)
    {
        await using var command = VacuumPcApp.Command(connection, $"SELECT 1 FROM vacuum.carriers WHERE robot_id = {robot} ");
#pragma warning disable CA2100 // Fixed text written in the test.
        command.CommandText += how;
#pragma warning restore CA2100
        await command.ExecuteNonQueryAsync(Ct);
    }
}
