using AwesomeAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Tests.Passkeys;

public sealed class StepUpRulesTests
{
    [Theory]
    [InlineData("tv.power-off")]
    [InlineData("devices.pair-approve")]
    [InlineData("identity.password-change")]
    [InlineData("a")]
    [InlineData("a1.b2-c3")]
    [InlineData("0")]
    public void ValidActions_AreAccepted(string action) => StepUp.IsValidAction(action).Should().BeTrue();

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("Tv.Power")]
    [InlineData("tv power")]
    [InlineData("tv_power")]
    [InlineData(".tv")]
    [InlineData("tv.")]
    [InlineData("-tv")]
    [InlineData("tv..off")]
    [InlineData("tv.-off")]
    [InlineData("tv.off\n")]
    [InlineData("ação")]
    public void InvalidActions_AreRejected(string? action) => StepUp.IsValidAction(action).Should().BeFalse();

    [Fact]
    public void ActionLimit_Is64Characters()
    {
        StepUp.IsValidAction(new string('a', 64)).Should().BeTrue();
        StepUp.IsValidAction(new string('a', 65)).Should().BeFalse();
    }

    [Fact]
    public void Policy_PrefixesTheActionAndRejectsAnInvalidOne()
    {
        StepUp.Policy("tv.power-off").Should().Be("stepup:tv.power-off");

        var act = () => StepUp.Policy("Tv Power");

        act.Should().Throw<ArgumentException>("uma rota com nome inválido nunca liberaria e passaria despercebida");
    }

    [Fact]
    public void TryGetAction_OnlyRecognisesStepUpPolicies()
    {
        StepUp.TryGetAction("stepup:tv.power-off", out var action).Should().BeTrue();
        action.Should().Be("tv.power-off");
        StepUp.TryGetAction("StreamAccess", out _).Should().BeFalse();
        StepUp.TryGetAction("stepup:INVALIDA", out _).Should().BeFalse();
        StepUp.TryGetAction(null, out _).Should().BeFalse();
    }

    [Fact]
    public async Task PolicyProvider_BuildsTheRequirement_AndKeepsTheDefaultAndFallbackPolicies()
    {
        var authorization = new AuthorizationOptions();
        authorization.AddPolicy("existente", p => p.RequireAuthenticatedUser());
        authorization.FallbackPolicy = new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build();
        var provider = new StepUpPolicyProvider(Options.Create(authorization));

        var stepUp = await provider.GetPolicyAsync(StepUp.Policy("tv.power-off"));
        var existing = await provider.GetPolicyAsync("existente");
        var unknown = await provider.GetPolicyAsync("nao-existe");
        var fallback = await provider.GetFallbackPolicyAsync();
        var defaultPolicy = await provider.GetDefaultPolicyAsync();

        stepUp!.Requirements.OfType<StepUpRequirement>().Should().ContainSingle().Which.Action.Should().Be("tv.power-off");
        existing.Should().NotBeNull();
        unknown.Should().BeNull();
        fallback.Should().NotBeNull("a regra de autenticado por padrão não pode sumir");
        defaultPolicy.Should().NotBeNull();
    }

    [Fact]
    public void GuestPasskeyActions_AreExactlyTheFiveOfTheRecords_AndNeverThePasswordOnes()
    {
        GuestPasskeyActions.All.Should().BeEquivalentTo(
            ["devices.pc-unlock", "devices.pc-prelogon", "devices.pc-files", "identity.passkey-remove", "identity.qr-login-approve"]);
        GuestPasskeyActions.All.Should().NotIntersectWith(GuestStepUpActions.All);
        GuestPasskeyActions.IsAllowed(null).Should().BeFalse();
        GuestPasskeyActions.IsAllowed("Devices.pc-unlock").Should().BeFalse();
    }

    [Theory]
    [InlineData("identity.guest-invite")]
    [InlineData("identity.permissions-change")]
    public async Task TheActionsOfWhoManagesPeople_AreOpenOnlyToTheOwnerAndToThem(string action)
    {
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Guest, action).Should().BeFalse();
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Guest, action, managesPeople: true).Should().BeTrue();
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Guest, "identity.people-manager-change", managesPeople: true).Should().BeFalse();
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Guest, "identity.system-settings-change", managesPeople: true).Should().BeFalse();
        StepUpActions.CanConfirmWithPasskey("outro", action, managesPeople: true).Should().BeFalse();

        var policy = await new StepUpPolicyProvider(Options.Create(new AuthorizationOptions())).GetPolicyAsync(StepUp.Policy(action));

        policy!.Requirements.OfType<PeopleManagerRequirement>().Should().ContainSingle();
        policy.Requirements.OfType<ActiveAccountRequirement>().Should().ContainSingle();
        policy.Requirements.OfType<StepUpRequirement>().Should().ContainSingle().Which.Action.Should().Be(action);
    }

    [Theory]
    [InlineData("devices.pc-unlock", true)]
    [InlineData("devices.pc-prelogon", true)]
    [InlineData("devices.pc-files", true)]
    [InlineData("identity.passkey-remove", true)]
    [InlineData("identity.qr-login-approve", true)]
    [InlineData("identity.people-manager-change", false)]
    [InlineData("identity.system-settings-change", false)]
    [InlineData("identity.password-change", false)]
    [InlineData("identity.factor-manage", false)]
    [InlineData("identity.password-recovery", false)]
    [InlineData("tv.bind-agent", false)]
    [InlineData("tv.siri-token", false)]
    [InlineData("devices.pc-power", false)]
    [InlineData("devices.agent-maintenance", false)]
    [InlineData("devices.pair-self", false)]
    [InlineData("acao.nova", false)]
    public async Task Guest_IsAcceptedOnlyInTheClosedList_ByTheRuleAndByThePolicy(string action, bool guestAllowed)
    {
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Guest, action).Should().Be(guestAllowed);
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Owner, action).Should().BeTrue();
        StepUpActions.CanConfirmWithPasskey(null, action).Should().BeFalse();
        StepUpActions.CanConfirmWithPasskey("outro", action).Should().BeFalse();

        var policy = await new StepUpPolicyProvider(Options.Create(new AuthorizationOptions())).GetPolicyAsync(StepUp.Policy(action));

        string[] roles = guestAllowed ? [AccountRoles.Owner, AccountRoles.Guest] : [AccountRoles.Owner];
        policy!.Requirements.OfType<AccountRoleRequirement>().Should().ContainSingle().Which.Roles.Should().BeEquivalentTo(roles);
        policy.Requirements.OfType<ActiveAccountRequirement>().Should().HaveCount(guestAllowed ? 1 : 0);
        policy.Requirements.OfType<StepUpRequirement>().Should().ContainSingle().Which.Action.Should().Be(action);
    }

    [Theory]
    [InlineData("devices.pc-unlock", true)]
    [InlineData("devices.pc-prelogon", true)]
    [InlineData("devices.pc-files", false)]
    public void OnlyTheActionsOnTheWindowsScreens_AreSingleUse(string action, bool singleUse) =>
        StepUpActions.IsSingleUse(action).Should().Be(singleUse);

    [Theory]
    [InlineData("devices.pc-prelogon", true)]
    [InlineData("devices.pc-unlock", false)]
    [InlineData("devices.pc-files", false)]
    [InlineData("identity.passkey-remove", false)]
    [InlineData("acao.nova", false)]
    public void OnlyTheAccessBeforeTheSignIn_IsConfirmedForOneTarget(string action, bool needsTarget) =>
        StepUpActions.NeedsTarget(action).Should().Be(needsTarget);

    [Theory]
    [InlineData("identity.household-invite")]
    [InlineData("identity.household-manage")]
    public async Task TheActionsOfAFamily_AreConfirmedByAnyHolder_AGuestAccountOnlyWithThePassword(string action)
    {
        GuestStepUpActions.IsAllowed(action).Should().BeTrue();
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Guest, action).Should().BeFalse();
        StepUpActions.CanConfirmWithPasskey(AccountRoles.Owner, action).Should().BeTrue();

        var policy = await new StepUpPolicyProvider(Options.Create(new AuthorizationOptions())).GetPolicyAsync(StepUp.Policy(action));

        policy!.Requirements.OfType<AccountRoleRequirement>().Should().ContainSingle().Which.Roles.Should().BeEquivalentTo(
            [AccountRoles.Owner, AccountRoles.Guest]);
        policy.Requirements.OfType<ActiveAccountRequirement>().Should().ContainSingle();
        policy.Requirements.OfType<StepUpRequirement>().Should().ContainSingle().Which.Action.Should().Be(action);
    }

    [Fact]
    public void Confirmation_IsValidOnlyBeforeItsExpiry()
    {
        var now = new DateTimeOffset(2026, 10, 18, 12, 0, 0, TimeSpan.Zero);
        var confirmation = StepUpConfirmation.Create(Guid.NewGuid(), Guid.NewGuid(), "tv.power-off", now, TimeSpan.FromMinutes(5));

        confirmation.ExpiresAt.Should().Be(now.AddMinutes(5));
        confirmation.IsValidAt(now).Should().BeTrue();
        confirmation.IsValidAt(now.AddMinutes(5) - TimeSpan.FromTicks(1)).Should().BeTrue();
        confirmation.IsValidAt(now.AddMinutes(5)).Should().BeFalse();
        confirmation.IsValidAt(now.AddHours(1)).Should().BeFalse();
    }

    [Fact]
    public void Confirmation_NeedsAPositiveWindow()
    {
        var act = () => StepUpConfirmation.Create(Guid.NewGuid(), Guid.NewGuid(), "a", DateTimeOffset.UnixEpoch, TimeSpan.Zero);

        act.Should().Throw<ArgumentOutOfRangeException>();
    }

    [Fact]
    public void Challenge_LastsTwoMinutes()
    {
        var now = new DateTimeOffset(2026, 10, 18, 12, 0, 0, TimeSpan.Zero);

        var challenge = WebAuthnChallenge.Create(Guid.NewGuid(), ChallengePurposes.StepUp, "tv.power-off", "{}", now);

        challenge.ExpiresAt.Should().Be(now.AddMinutes(2));
    }

    [Fact]
    public void Options_DefaultToFiveMinutes_AndRejectOutOfRangeValues()
    {
        new StepUpOptions().Validity.Should().Be(TimeSpan.FromMinutes(5));
        StepUpOptions.IsValid(new StepUpOptions { Minutes = 0 }).Should().BeFalse();
        StepUpOptions.IsValid(new StepUpOptions { Minutes = 61 }).Should().BeFalse();
        StepUpOptions.IsValid(new StepUpOptions { Minutes = 1 }).Should().BeTrue();
    }
}

public sealed class PasskeyRulesTests
{
    [Theory]
    [InlineData(1, false)]
    [InlineData(0, false)]
    [InlineData(2, true)]
    [InlineData(5, true)]
    public void LastPasskey_CannotBeRemoved(int count, bool allowed) => PasskeyRules.CanRemove(count).Should().Be(allowed);

    [Theory]
    [InlineData(0, 0, true)]
    [InlineData(0, 1, true)]
    [InlineData(5, 6, true)]
    [InlineData(5, 5, false)]
    [InlineData(5, 4, false)]
    [InlineData(5, 0, false)]
    public void SignCount_MustGrow_OrStayZeroForAuthenticatorsThatDoNotCount(long stored, long received, bool accepted) =>
        PasskeyRules.SignCountAdvances(stored, received).Should().Be(accepted);

    [Fact]
    public void Name_IsTrimmedAndBounded()
    {
        PasskeyRules.NormalizeName("  iPhone  ").Should().Be("iPhone");
        PasskeyRules.NormalizeName(null).Should().BeNull();
        PasskeyRules.NormalizeName("   ").Should().BeNull();
        PasskeyRules.NormalizeName(new string('a', PasskeyRules.MaxNameLength)).Should().NotBeNull();
        PasskeyRules.NormalizeName(new string('a', PasskeyRules.MaxNameLength + 1)).Should().BeNull();
    }
}
