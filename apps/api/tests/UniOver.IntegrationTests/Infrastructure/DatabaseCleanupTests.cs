namespace UniOver.IntegrationTests.Infrastructure;

[Collection(PostgresGroup.Name)]
public sealed class DatabaseCleanupTests(PostgresFixture postgres)
{
    // Nome do banco criado pelo outro teste desta classe; a ordem de execução não é fixa, então quem roda depois
    // confere que o banco do que rodou antes já foi apagado.
    private static string? _earlierDatabase;

    [Fact]
    public async Task ADatabaseOfAFinishedTestIsDroppedWhenTheNextOneIsCreated_FirstProbe()
    {
        await AssertEarlierDatabaseGoneAsync();
        var database = await postgres.CreateDatabaseAsync();
        Assert.True(await postgres.DatabaseExistsAsync(database.Name));
        _earlierDatabase = database.Name;
    }

    [Fact]
    public async Task ADatabaseOfAFinishedTestIsDroppedWhenTheNextOneIsCreated_SecondProbe()
    {
        await AssertEarlierDatabaseGoneAsync();
        var database = await postgres.CreateDatabaseAsync();
        Assert.True(await postgres.DatabaseExistsAsync(database.Name));
        _earlierDatabase = database.Name;
    }

    [Fact]
    public async Task TwoDatabasesOfTheSameTestCoexist()
    {
        var first = await postgres.CreateDatabaseAsync();
        var second = await postgres.CreateDatabaseAsync();

        Assert.True(await postgres.DatabaseExistsAsync(first.Name));
        Assert.True(await postgres.DatabaseExistsAsync(second.Name));
    }

    private async Task AssertEarlierDatabaseGoneAsync()
    {
        var earlier = _earlierDatabase;
        if (earlier is null)
        {
            return;
        }

        // Cria um banco só para disparar a limpeza dos anteriores, depois confere em pg_database.
        await postgres.CreateDatabaseAsync();
        Assert.False(await postgres.DatabaseExistsAsync(earlier));
    }
}
