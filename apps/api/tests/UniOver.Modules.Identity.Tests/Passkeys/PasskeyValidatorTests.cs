using AwesomeAssertions;
using Fido2NetLib;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.CompletePasskeyRegistration;

namespace UniOver.Modules.Identity.Tests.Passkeys;

public sealed class PasskeyValidatorTests
{
    private static readonly Guid Challenge = new("0199a1b2-0000-7000-8000-000000000001");

    private static AuthenticatorAttestationRawResponse Credential() => new()
    {
        Response = new AuthenticatorAttestationRawResponse.AttestationResponse { AttestationObject = [1], ClientDataJson = [1] },
    };

    private static string[] InvalidFields(CompletePasskeyRegistrationRequest? request) =>
        [.. CompletePasskeyRegistrationValidator.Validate(request).Keys];

    private static string[] InvalidFieldsWithName(string? name) => InvalidFields(new(Challenge, name, Credential()));

    [Fact]
    public void AMissingBody_ReportsTheRequiredFields_AndNotTheOptionalName()
    {
        InvalidFields(null).Should().BeEquivalentTo("challengeId", "credential");
    }

    [Fact]
    public void AMissingOrEmptyChallenge_ReportsOnlyTheChallenge()
    {
        InvalidFields(new(null, null, Credential())).Should().Equal("challengeId");
        InvalidFields(new(Guid.Empty, null, Credential())).Should().Equal("challengeId");
    }

    [Fact]
    public void ACredentialThatIsMissingOrHasNoResponse_ReportsOnlyTheCredential()
    {
        var withoutResponse = new AuthenticatorAttestationRawResponse { Response = null! };

        InvalidFields(new(Challenge, null, null)).Should().Equal("credential");
        InvalidFields(new(Challenge, null, withoutResponse)).Should().Equal("credential");
    }

    [Fact]
    public void ABlankName_CountsAsAbsent_WhateverItsSize()
    {
        InvalidFieldsWithName(null).Should().BeEmpty();
        InvalidFieldsWithName("").Should().BeEmpty();
        InvalidFieldsWithName(new string(' ', PasskeyRules.MaxNameLength + 1)).Should().BeEmpty();
    }

    [Fact]
    public void TheName_IsMeasuredWithoutTheSpacesAround_UpToTheLimit()
    {
        var longest = new string('x', PasskeyRules.MaxNameLength);

        InvalidFieldsWithName($"  {longest}  ").Should().BeEmpty();
        InvalidFieldsWithName(longest + "x").Should().Equal("name");
    }
}
