using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Login;

namespace UniOver.Modules.Identity.Tests.Security;

public sealed class LoginValidatorTests
{
    private const string Email = "dono@uniover.test";
    private const string Password = "senha-de-teste";

    private static string[] InvalidFields(string? email, string? password) =>
        [.. LoginValidator.Validate(new LoginRequest(email, password)).Keys];

    private static string EmailOf(int length) => new string('a', length - "@b.co".Length) + "@b.co";

    [Fact]
    public void AMissingBody_ReportsBothFields()
    {
        LoginValidator.Validate(null).Keys.Should().BeEquivalentTo("email", "password");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("sem-arroba")]
    public void AMissingOrMalformedEmail_ReportsOnlyTheEmail(string? email)
    {
        InvalidFields(email, Password).Should().Equal("email");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void AMissingPassword_ReportsOnlyThePassword(string? password)
    {
        InvalidFields(Email, password).Should().Equal("password");
    }

    [Theory]
    [InlineData("x")]
    [InlineData(" ")]
    public void APasswordShorterThanThePolicy_IsAccepted_BecauseTheLoginGivesNoHint(string password)
    {
        InvalidFields(Email, password).Should().BeEmpty();
    }

    [Fact]
    public void ThePassword_IsAcceptedAtTheLimit_AndRefusedOnePastIt()
    {
        InvalidFields(Email, new string('x', PasswordPolicy.MaximumLength)).Should().BeEmpty();
        InvalidFields(Email, new string('x', PasswordPolicy.MaximumLength + 1)).Should().Equal("password");
    }

    [Fact]
    public void TheEmail_IsMeasuredWithoutTheSpacesAround_UpToTheLimit()
    {
        InvalidFields($"  {EmailOf(EmailRules.MaximumLength)}  ", Password).Should().BeEmpty();
        InvalidFields(EmailOf(EmailRules.MaximumLength + 1), Password).Should().Equal("email");
    }
}
