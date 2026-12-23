namespace UniOver.IntegrationTests.Infrastructure;

public sealed class PostgresServerChoiceTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void AnUnsetVariable_KeepsTheContainer(string? value) => Assert.Null(PostgresFixture.ExternalServer(value));

    [Theory]
    [InlineData("localhost")]
    [InlineData("LocalHost")]
    [InlineData("127.0.0.1")]
    [InlineData("127.0.0.2")]
    [InlineData("::1")]
    public void ALoopbackHost_IsUsedAsGiven(string host)
    {
        var value = $"Host={host};Port=5499;Username=postgres;Password=descartavel";

        Assert.Equal(value, PostgresFixture.ExternalServer(value));
    }

    [Theory]
    [InlineData("Host=db.example.com")]
    [InlineData("Host=10.0.0.5")]
    [InlineData("Host=0.0.0.0")]
    [InlineData("Host=localhost.example.com")]
    [InlineData("Host=localhost,db.example.com")]
    [InlineData("Username=postgres")]
    public void AnyOtherHost_IsRefused_WithoutEchoingThePassword(string server)
    {
        var error = Assert.Throws<InvalidOperationException>(
            () => PostgresFixture.ExternalServer(server + ";Password=senha-que-nao-aparece"));

        Assert.Contains(PostgresFixture.ExternalServerVariable, error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("senha-que-nao-aparece", error.Message, StringComparison.Ordinal);
    }
}
