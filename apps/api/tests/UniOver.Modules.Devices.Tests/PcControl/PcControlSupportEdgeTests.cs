using AwesomeAssertions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Bordas do suporte do controle do PC: lojas em memória, cache de alvos, escolha do PC, teto de teclas e erros HTTP.</summary>
public sealed class PcControlSupportEdgeTests
{
    private static readonly DateTimeOffset T0 = new(2026, 12, 6, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid User = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e11");
    private static readonly Guid Other = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22");

    private static AgentPresenceInfo Presence(string agent, bool connected, DateTimeOffset? helloAt) =>
        new(agent, connected, connected ? T0 : null, "1.0", [], null, HelloAt: helloAt);

    private static PcCandidate Candidate(Guid paired, bool connected, int ageMinutes, string slug = "pc") =>
        new(Guid.NewGuid(), slug, paired, T0.AddMinutes(-ageMinutes), connected, [], null);

    // ---- PcAppsStore ----

    [Fact]
    public void AppsStore_UnknownAgentIsEmpty_AndSetReplacesTheWholeList()
    {
        var store = new PcAppsStore();
        store.Get("pc-a").Should().BeEmpty();
        store.Set("pc-a", [new PcApp("1", "Um"), new PcApp("2", "Dois")]);
        store.Set("pc-a", []);
        store.Get("pc-a").Should().BeEmpty();
        store.Get("PC-A").Should().BeEmpty();
    }

    [Fact]
    public void AppsStore_SlugsAreCaseSensitive_AndIndependent()
    {
        var store = new PcAppsStore();
        store.Set("pc-a", [new PcApp("1", "Um")]);
        store.Set("PC-A", [new PcApp("2", "Dois")]);
        store.Get("pc-a").Should().ContainSingle().Which.Id.Should().Be("1");
        store.Get("PC-A").Should().ContainSingle().Which.Id.Should().Be("2");
    }

    // ---- PcVolumeStore ----

    [Fact]
    public void VolumeStore_ForgetOfUnknownAgentIsHarmless_AndLastValueWins()
    {
        var store = new PcVolumeStore();
        store.Forget("nobody");
        store.Get("pc").Should().BeNull();
        store.Set("pc", new PcVolumeState(10, false));
        store.Set("pc", new PcVolumeState(0, true));
        store.Get("pc").Should().Be(new PcVolumeState(0, true));
    }

    [Fact]
    public void VolumeStore_PresenceThrowsOnNull()
    {
        var act = () => new PcVolumeStore().OnPresenceChanged(null!);
        act.Should().Throw<ArgumentNullException>();
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public void VolumeStore_PresenceWithoutAFreshHello_DropsTheLevel(bool connected, bool hasHello)
    {
        var store = new PcVolumeStore();
        store.Set("pc", new PcVolumeState(50, false));
        store.Set("other", new PcVolumeState(70, false));
        store.OnPresenceChanged(Presence("pc", connected, hasHello ? T0 : null));
        store.Get("pc").Should().BeNull();
        store.Get("other").Should().NotBeNull();
    }

    [Fact]
    public void VolumeStore_ConnectedWithHello_KeepsTheLevel()
    {
        var store = new PcVolumeStore();
        store.Set("pc", new PcVolumeState(50, true));
        store.OnPresenceChanged(Presence("pc", true, T0));
        store.Get("pc").Should().Be(new PcVolumeState(50, true));
    }

    // ---- PcMediaStates ----

    [Fact]
    public void MediaStates_DropOnDisconnect_AndKeepOthers()
    {
        var states = new PcMediaStates();
        var playing = new PcNowPlaying("playing", "t", "a", "app", T0);
        states.Set("pc", playing);
        states.Set("other", playing);
        states.OnPresenceChanged(Presence("pc", true, T0));
        states.Get("pc").Should().Be(playing);
        states.OnPresenceChanged(Presence("pc", true, null));
        states.Get("pc").Should().Be(playing, "a new connection may still owe the result of the reading");
        states.OnPresenceChanged(Presence("pc", false, null));
        states.Get("pc").Should().BeNull();
        states.Get("other").Should().Be(playing);
        states.OnPresenceChanged(Presence("unknown", false, null));
        states.Get("unknown").Should().BeNull();
    }

    [Fact]
    public void MediaStates_PresenceThrowsOnNull() =>
        ((Action)(() => new PcMediaStates().OnPresenceChanged(null!))).Should().Throw<ArgumentNullException>();

    // ---- PcClipboardInbox ----

    [Fact]
    public void Clipboard_TextWithoutAnExpectedRequestIsDropped()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var request = Guid.NewGuid();
        inbox.Set("pc", request, "senha");
        inbox.Count.Should().Be(0);
        inbox.Take("pc", request).Should().BeNull();
    }

    [Fact]
    public void Clipboard_IsDeliveredOnce_AndBoundToAgentAndRequest()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var r1 = Guid.NewGuid();
        var r2 = Guid.NewGuid();
        using var e1 = inbox.Expect("pc", r1, TestContext.Current.CancellationToken);
        using var e2 = inbox.Expect("pc", r2, TestContext.Current.CancellationToken);
        inbox.Set("pc", r1, "um");
        inbox.Set("pc", r2, "dois");
        inbox.Take("other", r1).Should().BeNull();
        inbox.Take("pc", r1).Should().Be("um");
        inbox.Take("pc", r1).Should().BeNull();
        inbox.Take("pc", r2).Should().Be("dois");
        inbox.Count.Should().Be(0);
    }

    [Fact]
    public void Clipboard_ASecondSetForTheSameRequestIsIgnored()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var r = Guid.NewGuid();
        using var e = inbox.Expect("pc", r, TestContext.Current.CancellationToken);
        inbox.Set("pc", r, "primeiro");
        inbox.Set("pc", r, "segundo");
        inbox.Take("pc", r).Should().Be("primeiro");
    }

    [Fact]
    public void Clipboard_EmptyTextIsDeliveredAsEmpty_NotNull()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var r = Guid.NewGuid();
        using var e = inbox.Expect("pc", r, TestContext.Current.CancellationToken);
        inbox.Set("pc", r, "");
        inbox.Take("pc", r).Should().BeEmpty();
    }

    [Fact]
    public void Clipboard_ExpiresExactlyAtTheLifetime_AndNothingIsLeft()
    {
        var time = new FakeTimeProvider(T0);
        var inbox = new PcClipboardInbox(time);
        var r = Guid.NewGuid();
        using var e = inbox.Expect("pc", r, TestContext.Current.CancellationToken);
        inbox.Set("pc", r, "x");
        time.Advance(PcClipboardInbox.Lifetime - TimeSpan.FromMilliseconds(1));
        inbox.Count.Should().Be(1);
        time.Advance(TimeSpan.FromMilliseconds(1));
        inbox.Count.Should().Be(0);
        inbox.Take("pc", r).Should().BeNull();
    }

    [Fact]
    public void Clipboard_DisposingTheExpectationDiscardsTheText_AndLaterSetIsDropped()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var r = Guid.NewGuid();
        var expectation = inbox.Expect("pc", r, TestContext.Current.CancellationToken);
        inbox.Set("pc", r, "x");
        expectation.Dispose();
        inbox.Count.Should().Be(0);
        inbox.Take("pc", r).Should().BeNull();
        inbox.Set("pc", r, "y");
        inbox.Count.Should().Be(0);
        expectation.Dispose();
    }

    [Fact]
    public void Clipboard_CancelledTokenDiscardsTheExpectation()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var r = Guid.NewGuid();
        using var cts = new CancellationTokenSource();
        using var e = inbox.Expect("pc", r, cts.Token);
        cts.Cancel();
        inbox.Set("pc", r, "x");
        inbox.Count.Should().Be(0);
    }

    [Fact]
    public void Clipboard_AlreadyCancelledTokenCancelsAtOnce()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var r = Guid.NewGuid();
        using var e = inbox.Expect("pc", r, new CancellationToken(true));
        inbox.Set("pc", r, "x");
        inbox.Count.Should().Be(0);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Clipboard_APcThatDrops_LosesOnlyItsOwn(bool hasHello)
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var mine = Guid.NewGuid();
        var theirs = Guid.NewGuid();
        var pending = Guid.NewGuid();
        using var e1 = inbox.Expect("pc", mine, TestContext.Current.CancellationToken);
        using var e2 = inbox.Expect("other", theirs, TestContext.Current.CancellationToken);
        using var e3 = inbox.Expect("pc", pending, TestContext.Current.CancellationToken);
        inbox.Set("pc", mine, "a");
        inbox.Set("other", theirs, "b");
        inbox.OnPresenceChanged(Presence("pc", false, hasHello ? T0 : null));
        inbox.Take("pc", mine).Should().BeNull();
        inbox.Take("other", theirs).Should().Be("b");
        // a espera ainda aberta do agente que caiu também foi esquecida
        inbox.Set("pc", pending, "c");
        inbox.Count.Should().Be(0);
    }

    [Fact]
    public void Clipboard_ANewConnection_KeepsWhatWaits_UntilTheRequestEnds()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var arrived = Guid.NewGuid();
        var pending = Guid.NewGuid();
        var first = inbox.Expect("pc", arrived, TestContext.Current.CancellationToken);
        var second = inbox.Expect("pc", pending, TestContext.Current.CancellationToken);
        inbox.Set("pc", arrived, "a");

        inbox.OnPresenceChanged(Presence("pc", true, null));
        inbox.Set("pc", pending, "b");

        inbox.Count.Should().Be(2);
        first.Dispose();
        second.Dispose();
        inbox.Count.Should().Be(0);
    }

    [Fact]
    public void Clipboard_PresenceWithHelloKeepsEverything_AndNullThrows()
    {
        var inbox = new PcClipboardInbox(new FakeTimeProvider(T0));
        var r = Guid.NewGuid();
        using var e = inbox.Expect("pc", r, TestContext.Current.CancellationToken);
        inbox.Set("pc", r, "x");
        inbox.OnPresenceChanged(Presence("pc", true, T0));
        inbox.Take("pc", r).Should().Be("x");
        ((Action)(() => inbox.OnPresenceChanged(null!))).Should().Throw<ArgumentNullException>();
    }

    // ---- PcTargetCache ----

    [Fact]
    public void TargetCache_EmptyListIsNeverStored()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        cache.Set(User, []);
        cache.TryGet(User, out var rows).Should().BeFalse();
        rows.Should().BeEmpty();
    }

    [Fact]
    public void TargetCache_ExpiresExactlyAtTheLifetime()
    {
        var time = new FakeTimeProvider(T0);
        var cache = new PcTargetCache(time);
        var row = new PcAgentRow(Guid.NewGuid(), "pc", User, T0);
        cache.Set(User, [row]);
        time.Advance(PcTargetCache.Lifetime - TimeSpan.FromTicks(1));
        cache.TryGet(User, out var rows).Should().BeTrue();
        rows.Should().ContainSingle();
        time.Advance(TimeSpan.FromTicks(1));
        cache.TryGet(User, out rows).Should().BeFalse();
        rows.Should().BeEmpty();
    }

    [Fact]
    public void TargetCache_UsersAreIndependent_AndClearForgetsAll()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        cache.Set(User, [new PcAgentRow(Guid.NewGuid(), "a", User, T0)]);
        cache.Set(Other, [new PcAgentRow(Guid.NewGuid(), "b", Other, T0)]);
        cache.TryGet(User, out var mine).Should().BeTrue();
        mine.Single().Slug.Should().Be("a");
        cache.Clear();
        cache.TryGet(User, out _).Should().BeFalse();
        cache.TryGet(Other, out _).Should().BeFalse();
        cache.Clear();
    }

    [Fact]
    public void TargetCache_SetAfterExpiryRenewsTheEntry_AndPrunesOthers()
    {
        var time = new FakeTimeProvider(T0);
        var cache = new PcTargetCache(time);
        cache.Set(Other, [new PcAgentRow(Guid.NewGuid(), "b", Other, T0)]);
        time.Advance(PcTargetCache.Lifetime);
        cache.Set(User, [new PcAgentRow(Guid.NewGuid(), "a", User, T0)]);
        cache.TryGet(Other, out _).Should().BeFalse();
        cache.TryGet(User, out _).Should().BeTrue();
    }

    [Fact]
    public void TargetCache_AReadStartedBeforeTheListWasForgotten_IsNotKept()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        var before = cache.Changes;
        cache.Clear();
        cache.Set(User, [new PcAgentRow(Guid.NewGuid(), "old", User, T0)], before);
        cache.TryGet(User, out _).Should().BeFalse("that read may not include the computer paired meanwhile");

        cache.Set(User, [new PcAgentRow(Guid.NewGuid(), "new", User, T0)], cache.Changes);
        cache.TryGet(User, out var rows).Should().BeTrue();
        rows.Single().Slug.Should().Be("new");
    }

    [Fact]
    public async Task RevokedInvalidator_ClearsTheCache_AndRejectsNull()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        cache.Set(User, [new PcAgentRow(Guid.NewGuid(), "a", User, T0)]);
        var handler = new PcAgentRevokedInvalidator(cache);
        await handler.HandleAsync(new UniOver.Modules.Devices.Contracts.Pairing.AgentRevoked(Guid.NewGuid(), T0, Guid.NewGuid(), "a"), TestContext.Current.CancellationToken);
        cache.TryGet(User, out _).Should().BeFalse();
        var act = () => handler.HandleAsync(null!, TestContext.Current.CancellationToken);
        await act.Should().ThrowAsync<ArgumentNullException>();
    }

    // ---- PcAgentResolver.Choose ----

    [Fact]
    public void Choose_NullCandidatesThrow_AndEmptyIsNull()
    {
        ((Action)(() => PcAgentResolver.Choose(null!, User))).Should().Throw<ArgumentNullException>();
        PcAgentResolver.Choose([], User).Should().BeNull();
    }

    [Fact]
    public void Choose_NeverFallsBackToSomeoneElsesPc()
    {
        PcAgentResolver.Choose([Candidate(Other, true, 5)], User).Should().BeNull();
        PcAgentResolver.Choose([Candidate(Guid.Empty, true, 5)], Guid.Empty).Should().NotBeNull();
    }

    [Fact]
    public void Choose_ConnectedBeatsOlder_AndOlderWinsAmongEquals()
    {
        var oldOffline = Candidate(User, false, 100, "old");
        var newOnline = Candidate(User, true, 1, "new");
        PcAgentResolver.Choose([oldOffline, newOnline], User)!.Slug.Should().Be("new");

        var a = Candidate(User, true, 10, "a");
        var b = Candidate(User, true, 20, "b");
        PcAgentResolver.Choose([a, b], User)!.Slug.Should().Be("b");
        PcAgentResolver.Choose([b, a], User)!.Slug.Should().Be("b");
        PcAgentResolver.Choose([Candidate(User, false, 3, "x"), Candidate(User, false, 9, "y")], User)!.Slug.Should().Be("y");
    }

    [Fact]
    public void Choose_ANamedPcIsTheOnlyAnswer_EvenOffline_AndNeverSomeoneElses()
    {
        var online = Candidate(User, true, 9, "online");
        var offline = Candidate(User, false, 3, "offline");
        var foreign = Candidate(Other, true, 20, "foreign");
        PcCandidate[] all = [online, offline, foreign];

        PcAgentResolver.Choose(all, User)!.Slug.Should().Be("online");
        PcAgentResolver.Choose(all, User, offline.AgentId)!.Slug.Should().Be("offline");
        PcAgentResolver.Choose(all, User, foreign.AgentId).Should().BeNull();
        PcAgentResolver.Choose(all, User, Guid.NewGuid()).Should().BeNull();
    }

    [Fact]
    public void Choose_CarriesTheFieldsOfTheChosenCandidate()
    {
        var hello = T0.AddSeconds(3);
        var mouse = new PcMouseInfo(true, 10);
        var c = new PcCandidate(Guid.NewGuid(), "pc", User, T0, true, ["pc.control.v1"], hello, "windows", mouse, "Notebook");
        var target = PcAgentResolver.Choose([c], User)!;
        target.AgentId.Should().Be(c.AgentId);
        target.Connected.Should().BeTrue();
        target.Capabilities.Should().Equal("pc.control.v1");
        target.HelloAt.Should().Be(hello);
        target.Os.Should().Be("windows");
        target.Mouse.Should().Be(mouse);
        target.Name.Should().Be("Notebook");
    }

    // ---- PcKeyBudget ----

    [Fact]
    public void KeyBudget_AllowsExactlyTheCeiling_AndRefusesOneMore()
    {
        var budget = new PcKeyBudget(new FakeTimeProvider(T0));
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        budget.TryTake(User, 1).Should().BeFalse();
        budget.TryTake(User, 0).Should().BeTrue();
    }

    [Fact]
    public void KeyBudget_ARequestOverTheCeilingIsRefusedWholeAndChargesNothing()
    {
        var budget = new PcKeyBudget(new FakeTimeProvider(T0));
        budget.TryTake(User, PcKeyBudget.PressesPerMinute + 1).Should().BeFalse();
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();
    }

    [Fact]
    public void KeyBudget_WindowIsFixedAndRestartsAtExactlyOneMinute()
    {
        var time = new FakeTimeProvider(T0);
        var budget = new PcKeyBudget(time);
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        time.Advance(TimeSpan.FromMinutes(1) - TimeSpan.FromTicks(1));
        budget.TryTake(User, 1).Should().BeFalse();
        time.Advance(TimeSpan.FromTicks(1));
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();
    }

    [Fact]
    public void KeyBudget_AccountsAreIndependent()
    {
        var budget = new PcKeyBudget(new FakeTimeProvider(T0));
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        budget.TryTake(Other, 1).Should().BeTrue();
    }

    [Fact]
    public void KeyBudget_RefundGivesBackButNeverBelowZero_AndIgnoresUnknownOrExpiredWindows()
    {
        var time = new FakeTimeProvider(T0);
        var budget = new PcKeyBudget(time);
        budget.Refund(User, 5);
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();
        budget.Refund(User, 10);
        budget.TryTake(User, 10).Should().BeTrue();
        budget.TryTake(User, 1).Should().BeFalse();
        budget.Refund(User, 1_000_000);
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();

        time.Advance(TimeSpan.FromMinutes(1));
        budget.Refund(User, 100);
        budget.TryTake(User, PcKeyBudget.PressesPerMinute).Should().BeTrue();
    }

    // ---- PcDeviceStates ----

    [Fact]
    public void DeviceStates_PendingDeniedAndApprovedTransitions()
    {
        var states = new PcDeviceStates(new FakeTimeProvider(T0));
        states.RefusalFor("pc", "dev").Should().BeNull();
        states.Set("pc", "dev", "pending");
        states.RefusalFor("pc", "dev").Should().Be(PcProblems.DevicePendingCode);
        states.Set("pc", "dev", "denied");
        states.RefusalFor("pc", "dev").Should().Be(PcProblems.DeviceDeniedCode);
        states.Set("pc", "dev", "approved");
        states.RefusalFor("pc", "dev").Should().BeNull();
        states.Set("pc", "other", "approved");
        states.RefusalFor("pc", "other").Should().BeNull();
    }

    [Fact]
    public void DeviceStates_UnknownStateCountsAsPending_AndKeysAreExact()
    {
        var states = new PcDeviceStates(new FakeTimeProvider(T0));
        states.Set("pc", "dev", "banana");
        states.RefusalFor("pc", "dev").Should().Be(PcProblems.DevicePendingCode);
        states.RefusalFor("pc", "DEV").Should().BeNull();
        states.RefusalFor("pc2", "dev").Should().BeNull();
    }

    [Fact]
    public void DeviceStates_ExpireExactlyAtTheValidity_AndRenewalExtends()
    {
        var time = new FakeTimeProvider(T0);
        var states = new PcDeviceStates(time);
        states.Set("pc", "dev", "pending");
        time.Advance(PcDeviceStates.Validity - TimeSpan.FromTicks(1));
        states.RefusalFor("pc", "dev").Should().NotBeNull();
        time.Advance(TimeSpan.FromTicks(1));
        states.RefusalFor("pc", "dev").Should().BeNull();

        states.Set("pc", "dev", "pending");
        time.Advance(TimeSpan.FromSeconds(20));
        states.Set("pc", "dev", "pending");
        time.Advance(TimeSpan.FromSeconds(20));
        states.RefusalFor("pc", "dev").Should().NotBeNull();
    }

    [Fact]
    public void DeviceStates_AreCappedAt256_ButExistingKeysStillUpdate_AndExpiredOnesMakeRoom()
    {
        var time = new FakeTimeProvider(T0);
        var states = new PcDeviceStates(time);
        for (var i = 0; i < 256; i++)
        {
            states.Set("pc", $"d{i}", "pending");
        }

        states.Set("pc", "extra", "denied");
        states.RefusalFor("pc", "extra").Should().BeNull();
        states.Set("pc", "d0", "denied");
        states.RefusalFor("pc", "d0").Should().Be(PcProblems.DeviceDeniedCode);

        time.Advance(PcDeviceStates.Validity);
        states.Set("pc", "extra", "denied");
        states.RefusalFor("pc", "extra").Should().Be(PcProblems.DeviceDeniedCode);
    }

    [Fact]
    public void DeviceStates_PresenceDropsOnlyThatAgent_UnlessItIsConnectedWithHello()
    {
        var states = new PcDeviceStates(new FakeTimeProvider(T0));
        states.Set("pc", "dev", "pending");
        states.Set("other", "dev", "pending");
        states.OnPresenceChanged(Presence("pc", true, T0));
        states.RefusalFor("pc", "dev").Should().NotBeNull();
        states.OnPresenceChanged(Presence("pc", true, null));
        states.RefusalFor("pc", "dev").Should().BeNull();
        states.RefusalFor("other", "dev").Should().NotBeNull();
        states.OnPresenceChanged(Presence("other", false, T0));
        states.RefusalFor("other", "dev").Should().BeNull();
        ((Action)(() => states.OnPresenceChanged(null!))).Should().Throw<ArgumentNullException>();
    }

    // ---- PcProblems ----

    [Theory]
    [InlineData("device_denied", true)]
    [InlineData("device_pending", true)]
    [InlineData("device_unknown", true)]
    [InlineData("DEVICE_DENIED", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void IsDeviceRefusal_MatchesOnlyTheThreeExactCodes(string? code, bool expected) =>
        PcProblems.IsDeviceRefusal(code).Should().Be(expected);

    [Fact]
    public void FromGateway_NullErrorThrows() =>
        ((Action)(() => PcProblems.FromGateway(null!))).Should().Throw<ArgumentNullException>();
}
