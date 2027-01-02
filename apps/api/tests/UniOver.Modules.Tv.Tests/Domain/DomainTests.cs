using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Domain;

public class DomainTests
{
    private static readonly DateTimeOffset Now = new(2026, 10, 19, 12, 0, 0, TimeSpan.Zero);

    private static TvStateSnapshot Snapshot(
        string power = "on", int? volume = 10, string? app = "tv.app", string connection = "hot", string? adbPermission = null, string? reason = null) =>
        new(power, volume, app, connection, Now, adbPermission, reason);

    [Fact]
    public void ChangingOnlyTheVolume_IsNotAPersistedChange()
    {
        Snapshot(volume: 10).SamePersistedFieldsAs(Snapshot(volume: 55)).Should().BeTrue();
    }

    [Theory]
    [InlineData("off", "tv.app", "hot")]
    [InlineData("on", "outro.app", "hot")]
    [InlineData("on", null, "hot")]
    [InlineData("on", "tv.app", "hibernating")]
    public void ChangingPowerAppOrConnection_IsAPersistedChange(string power, string? app, string connection)
    {
        Snapshot().SamePersistedFieldsAs(Snapshot(power: power, app: app, connection: connection)).Should().BeFalse();
    }

    [Fact]
    public void ComparingWithNothingStored_IsAChange()
    {
        Snapshot().SamePersistedFieldsAs(null).Should().BeFalse();
    }

    [Fact]
    public void StoredRow_MatchesTheSameStateEvenWhenTheAppIsTooLongToStore_AndIgnoresTheVolume()
    {
        var longApp = new string('p', 300);
        var record = TvStateRecord.Create("pc-casa", Snapshot(app: longApp, volume: 5));

        record.Matches(Snapshot(app: longApp, volume: 99)).Should().BeTrue();
        record.Matches(Snapshot(app: longApp, power: "off")).Should().BeFalse();
        record.Matches(Snapshot(app: "outro")).Should().BeFalse();
    }

    [Fact]
    public void State_WithoutAnAgent_ReportsDisconnected_AndHidesTheStaleVolume()
    {
        var state = TvState.From(Snapshot(volume: 33), agentOnline: false);

        state.Connection.Should().Be("disconnected");
        state.AgentOnline.Should().BeFalse();
        state.Volume.Should().BeNull();
        state.Power.Should().Be("on");
    }

    [Fact]
    public void State_WithoutAnAgent_CarriesSinceWhenItIsOff_AndNothingWhenItIsOn()
    {
        var since = new DateTimeOffset(2026, 10, 28, 22, 24, 0, TimeSpan.Zero);

        TvState.From(Snapshot(volume: 33), agentOnline: false, offlineSince: since).OfflineSince.Should().Be(since);
        TvState.From(null, agentOnline: false, offlineSince: since).OfflineSince.Should().Be(since);
        TvState.From(Snapshot(volume: 33), agentOnline: true, offlineSince: since).OfflineSince.Should().BeNull();
    }

    [Fact]
    public void ChangingOnlyTheAdbPermission_IsNotAPersistedChange()
    {
        Snapshot(adbPermission: "granted").SamePersistedFieldsAs(Snapshot(adbPermission: "missing")).Should().BeTrue();
        TvStateRecord.Create("pc-casa", Snapshot(adbPermission: "granted")).Matches(Snapshot(adbPermission: "pending")).Should().BeTrue();
    }

    [Theory]
    [InlineData("granted")]
    [InlineData("missing")]
    [InlineData("pending")]
    public void State_WithTheAgentOnline_CarriesTheAdbPermission_AndWithoutItHidesIt(string value)
    {
        TvState.From(Snapshot(adbPermission: value), agentOnline: true).AdbPermission.Should().Be(value);
        TvState.From(Snapshot(adbPermission: value), agentOnline: false).AdbPermission.Should().BeNull();
        TvState.From(Snapshot(), agentOnline: true).AdbPermission.Should().BeNull("o agente que não disse (Samsung, antigo) é desconhecido");
    }

    [Theory]
    [InlineData("granted", true)]
    [InlineData("missing", true)]
    [InlineData("pending", true)]
    [InlineData("GRANTED", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void AdbPermissionText_KnowsOnlyTheContractValues(string? value, bool known)
    {
        AdbPermissionText.IsKnown(value).Should().Be(known);
    }

    [Fact]
    public void State_CarriesTheAdbPermissionReason_OnlyWithTheAgentOnline()
    {
        TvState.From(Snapshot(adbPermission: "missing", reason: "tv_forgot"), agentOnline: true).AdbPermissionReason.Should().Be("tv_forgot");
        TvState.From(Snapshot(adbPermission: "missing", reason: "tv_forgot"), agentOnline: false).AdbPermissionReason.Should().BeNull();
        TvState.From(Snapshot(), agentOnline: true).AdbPermissionReason.Should().BeNull();
    }

    [Fact]
    public void State_CarriesTheWakeHints_OnlyWithTheAgentOnline()
    {
        var snapshot = new TvStateSnapshot("off", null, null, "disconnected", Now, WakeHints: [WakeHintText.Replug]);
        TvState.From(snapshot, agentOnline: true).WakeHints.Should().Equal(WakeHintText.Replug);
        TvState.From(snapshot, agentOnline: false).WakeHints.Should().BeNull();
        TvState.From(Snapshot(), agentOnline: true).WakeHints.Should().BeNull();
    }

    [Theory]
    [InlineData("screenless_off", true)]
    [InlineData("replug", true)]
    [InlineData("network_standby_off", false)]
    [InlineData(null, false)]
    public void WakeHintText_KnowsOnlyTheContractValues(string? value, bool known)
    {
        WakeHintText.IsKnown(value).Should().Be(known);
    }

    [Theory]
    [InlineData("tv_forgot", true)]
    [InlineData("never", true)]
    [InlineData("Tv_Forgot", false)]
    [InlineData("com espaço", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", false)]
    public void AdbPermissionText_AcceptsOnlyAShortLowercaseReason(string? value, bool valid)
    {
        AdbPermissionText.IsReason(value).Should().Be(valid);
    }

    [Fact]
    public void State_WithTheAgentOnline_KeepsWhatTheAgentSaid()
    {
        var state = TvState.From(Snapshot(volume: 33, connection: "hibernating"), agentOnline: true);

        state.Connection.Should().Be("hibernating");
        state.Volume.Should().Be(33);
        state.AgentOnline.Should().BeTrue();
    }

    [Fact]
    public void State_SaysWhetherTheTvHasAnAgentLinked_AndAssumesItDoesWhenNobodyTellsOtherwise()
    {
        TvState.From(null, agentOnline: false).AgentLinked.Should().BeTrue();
        TvState.From(Snapshot(), agentOnline: false, agentLinked: false).AgentLinked.Should().BeFalse();
        TvState.From(null, agentOnline: false, agentLinked: false).AgentLinked.Should().BeFalse();
    }

    [Fact]
    public void State_BeforeAnyReport_IsUnknown()
    {
        var state = TvState.From(null, agentOnline: true);

        state.Power.Should().Be("unknown");
        state.Connection.Should().Be("disconnected");
        state.UpdatedAt.Should().BeNull();
    }

    private static readonly AppGoneRule AtOnce = new(1, TimeSpan.Zero);

    [Fact]
    public void Merge_OnAnEmptyCatalog_CreatesShortcutsByPositionInTheOrderTheTvGave()
    {
        var (added, changed) = ShortcutCatalog.Merge(
            [], [new IncomingApp("a.um", "Um"), new IncomingApp("b.dois", null), new IncomingApp("c.tres", "Três")], Now);

        changed.Should().BeTrue();
        added.Select(s => (s.Package, s.Position)).Should().Equal(("a.um", 1), ("b.dois", 2), ("c.tres", 3));
        added.Select(s => s.TvLabel).Should().Equal("Um", null, "Três");
        added.Should().OnlyContain(s => s.IsActive && s.CustomLabel == null);
    }

    [Fact]
    public void Merge_KeepsTheOwnersLabelAndPosition_AndUpdatesOnlyTheTvLabel()
    {
        var (first, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um"), new IncomingApp("b.dois", "Dois")], Now);
        first[0].SetCustomLabel("Meu app", Now);

        // A TV passa a listar em outra ordem e com o rótulo de um app mudado.
        var (added, changed) = ShortcutCatalog.Merge(first, [new IncomingApp("b.dois", "Dois novo"), new IncomingApp("a.um", "Um")], Now);

        added.Should().BeEmpty();
        changed.Should().BeTrue();
        first[0].CustomLabel.Should().Be("Meu app");
        first[0].Position.Should().Be(1);
        first[1].Position.Should().Be(2);
        first[1].TvLabel.Should().Be("Dois novo");
    }

    [Fact]
    public void Merge_AppsThatVanished_AreKeptButInactive_AndComeBackInTheSamePlace()
    {
        var (first, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um"), new IncomingApp("b.dois", "Dois")], Now);

        ShortcutCatalog.Merge(first, [new IncomingApp("a.um", "Um")], Now, gone: AtOnce);
        first.Single(s => s.Package == "b.dois").IsActive.Should().BeFalse();
        first.Should().HaveCount(2, "nada é apagado");

        var (added, _) = ShortcutCatalog.Merge(first, [new IncomingApp("a.um", "Um"), new IncomingApp("b.dois", "Dois")], Now);
        added.Should().BeEmpty();
        first.Single(s => s.Package == "b.dois").IsActive.Should().BeTrue();
        first.Single(s => s.Package == "b.dois").Position.Should().Be(2);
    }

    [Fact]
    public void Merge_NewAppsGoToTheEnd_WithoutRenumberingAnyone()
    {
        var (first, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um"), new IncomingApp("b.dois", "Dois")], Now);

        var (added, _) = ShortcutCatalog.Merge(first, [new IncomingApp("z.novo", "Novo"), new IncomingApp("a.um", "Um")], Now);

        added.Should().ContainSingle().Which.Position.Should().Be(3);
        first.Select(s => s.Position).Should().Equal(1, 2);
    }

    [Fact]
    public void Merge_AnAppTheOwnerHid_StaysHiddenAfterANewList()
    {
        var (first, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um")], Now);
        first[0].SetEnabled(false, Now);

        ShortcutCatalog.Merge(first, [new IncomingApp("a.um", "Um")], Now);

        first[0].IsActive.Should().BeFalse();
    }

    [Fact]
    public void TheShortcutTheScreenReceives_SeparatesWhatIsOnTheRemoteFromWhatIsInstalled()
    {
        var (list, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um")], Now);
        var shortcut = list.Single();

        TvShortcut.From(shortcut).Should().Match<TvShortcut>(s => s.Enabled && s.Installed);

        // O dono tirou o app do controle: segue instalado (e, por isso, aberto pelo painel Apps).
        shortcut.SetEnabled(false, Now);
        TvShortcut.From(shortcut).Should().Match<TvShortcut>(s => !s.Enabled && s.Installed);

        // O app saiu da TV: nem instalado nem no controle, mesmo que o dono o tenha fixado antes.
        shortcut.SetEnabled(true, Now);
        ShortcutCatalog.Merge(list, [new IncomingApp("b.dois", "Dois")], Now, gone: AtOnce);
        TvShortcut.From(shortcut).Should().Match<TvShortcut>(s => !s.Enabled && !s.Installed);
    }

    [Fact]
    public void Merge_IgnoresARepeatedPackage()
    {
        var (added, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um"), new IncomingApp("a.um", "Outro")], Now);

        added.Should().ContainSingle().Which.TvLabel.Should().Be("Um");
    }

    [Fact]
    public void CustomLabel_BlankClearsIt_AndIsTrimmed()
    {
        var (list, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um")], Now);

        list[0].SetCustomLabel("  Streaming  ", Now);
        list[0].CustomLabel.Should().Be("Streaming");
        list[0].SetCustomLabel("   ", Now);
        list[0].CustomLabel.Should().BeNull();
    }

    [Fact]
    public void CustomLabel_IsStoredNormalized()
    {
        var (list, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um")], Now);

        list[0].SetCustomLabel("  Meu\U000000A0  app ", Now);

        list[0].CustomLabel.Should().Be("Meu app");
    }

    [Theory]
    [InlineData("\U0000202Eevil")]
    [InlineData("a\U0000200Bb")]
    [InlineData("a\nb")]
    public void CustomLabel_WithInvisibleOrControlCharacters_IsNeverStored_EvenIfTheValidationWasBypassed(string label)
    {
        var (list, _) = ShortcutCatalog.Merge([], [new IncomingApp("a.um", "Um")], Now);
        list[0].SetCustomLabel("Meu app", Now);

        FluentActions.Invoking(() => list[0].SetCustomLabel(label, Now)).Should().Throw<ArgumentException>();

        list[0].CustomLabel.Should().Be("Meu app", "o rótulo anterior fica");
    }

    private static List<Shortcut> Catalog(params string[] packages)
    {
        var (list, _) = ShortcutCatalog.Merge([], [.. packages.Select(p => new IncomingApp(p, p))], Now);
        return [.. list];
    }

    private static Guid[] IdsOf(IReadOnlyList<Shortcut> list, params string[] packagesInOrder) =>
        [.. packagesInOrder.Select(p => list.Single(s => s.Package == p).Id)];

    private static string[] InOrder(IEnumerable<Shortcut> list) => [.. list.OrderBy(s => s.Position).Select(s => s.Package)];

    [Fact]
    public void Reorder_PutsEveryShortcutInTheGivenOrder_NumberedFromOneToN()
    {
        var list = Catalog("a.um", "b.dois", "c.tres", "d.quatro");
        var later = Now.AddMinutes(5);

        var ok = ShortcutCatalog.TryReorder(list, IdsOf(list, "c.tres", "a.um", "d.quatro", "b.dois"), later, out var changed);

        ok.Should().BeTrue();
        changed.Should().BeTrue();
        InOrder(list).Should().Equal("c.tres", "a.um", "d.quatro", "b.dois");
        list.OrderBy(s => s.Position).Select(s => s.Position).Should().Equal(1, 2, 3, 4);
    }

    [Fact]
    public void Reorder_TouchesOnlyTheShortcutsThatMoved()
    {
        var list = Catalog("a.um", "b.dois", "c.tres");
        var later = Now.AddMinutes(5);

        // Só o "c" e o "b" trocam de lugar: o "a" fica como estava, inclusive no UpdatedAt.
        ShortcutCatalog.TryReorder(list, IdsOf(list, "a.um", "c.tres", "b.dois"), later, out _);

        list.Single(s => s.Package == "a.um").UpdatedAt.Should().Be(Now);
        list.Single(s => s.Package == "b.dois").UpdatedAt.Should().Be(later);
        list.Single(s => s.Package == "c.tres").UpdatedAt.Should().Be(later);
    }

    [Fact]
    public void Reorder_WithTheOrderThatAlreadyExists_IsValidButChangesNothing()
    {
        var list = Catalog("a.um", "b.dois");

        var ok = ShortcutCatalog.TryReorder(list, IdsOf(list, "a.um", "b.dois"), Now.AddMinutes(5), out var changed);

        ok.Should().BeTrue();
        changed.Should().BeFalse();
        list.Should().OnlyContain(s => s.UpdatedAt == Now);
    }

    [Fact]
    public void Reorder_IncludesTheOnesOutOfTheControlAndTheOnesThatLeftTheTv()
    {
        var list = Catalog("a.um", "b.dois", "c.tres");
        list[1].SetEnabled(false, Now);
        ShortcutCatalog.Merge(list, [new IncomingApp("a.um", "a.um"), new IncomingApp("b.dois", "b.dois")], Now, gone: AtOnce);
        list[2].IsActive.Should().BeFalse("o c saiu da TV");

        ShortcutCatalog.TryReorder(list, IdsOf(list, "c.tres", "b.dois", "a.um"), Now.AddMinutes(1), out _).Should().BeTrue();

        InOrder(list).Should().Equal("c.tres", "b.dois", "a.um");
        list.Single(s => s.Package == "b.dois").IsActive.Should().BeFalse("a ordem não muda quem está no controle");
    }

    [Fact]
    public void Reorder_NormalizesPositionsThatHadGaps()
    {
        // Mesmo com a ordem igual, posições 1 e 3 passam a ser 1 e 2.
        List<Shortcut> list = [Shortcut.Create("a.um", "a.um", 1, Now), Shortcut.Create("b.dois", "b.dois", 3, Now)];

        ShortcutCatalog.TryReorder(list, IdsOf(list, "a.um", "b.dois"), Now.AddMinutes(1), out var changed).Should().BeTrue();

        changed.Should().BeTrue();
        list.Select(s => s.Position).Should().Equal(1, 2);
    }

    [Fact]
    public void Reorder_RefusesAnythingThatIsNotAnExactPermutation_AndTouchesNothing()
    {
        var list = Catalog("a.um", "b.dois", "c.tres");
        var all = IdsOf(list, "a.um", "b.dois", "c.tres");
        var before = list.Select(s => (s.Id, s.Position, s.UpdatedAt)).ToList();
        var later = Now.AddMinutes(5);

        var invalid = new (string Why, Guid[] Ids)[]
        {
            ("falta um", [all[2], all[0]]),
            ("sobra um desconhecido", [all[2], all[0], all[1], Guid.NewGuid()]),
            ("um desconhecido no lugar de um", [all[2], Guid.NewGuid(), all[0]]),
            ("repetido", [all[2], all[2], all[0]]),
            ("vazia", []),
        };

        foreach (var (why, ids) in invalid)
        {
            ShortcutCatalog.TryReorder(list, ids, later, out var changed).Should().BeFalse(why);
            changed.Should().BeFalse(why);
        }

        list.Select(s => (s.Id, s.Position, s.UpdatedAt)).Should().Equal(before, "nenhuma recusa grava meia ordem");
    }

    [Fact]
    public void Reorder_OnAnEmptyCatalog_AcceptsTheEmptyList()
    {
        ShortcutCatalog.TryReorder([], [], Now, out var changed).Should().BeTrue();
        changed.Should().BeFalse();
    }

    [Fact]
    public void ANewListFromTheAgent_KeepsTheOwnersOrder_PutsNewAppsAtTheEnd_AndAnAppThatCameBackKeepsItsSlot()
    {
        var list = Catalog("a.um", "b.dois", "c.tres");
        ShortcutCatalog.TryReorder(list, IdsOf(list, "c.tres", "a.um", "b.dois"), Now.AddMinutes(1), out _);

        // "a.um" sai da TV, e chega uma lista com um app novo e os outros dois em outra ordem.
        var (added, _) = ShortcutCatalog.Merge(
            list, [new IncomingApp("z.novo", "Novo"), new IncomingApp("b.dois", "b.dois"), new IncomingApp("c.tres", "c.tres")], Now.AddMinutes(2));
        list.AddRange(added);

        added.Should().ContainSingle().Which.Position.Should().Be(4);
        InOrder(list).Should().Equal("c.tres", "a.um", "b.dois", "z.novo");

        // "a.um" volta: no mesmo lugar que o dono lhe deu, não no fim.
        ShortcutCatalog.Merge(list, [.. list.Select(s => new IncomingApp(s.Package, s.Package))], Now.AddMinutes(3));
        InOrder(list).Should().Equal("c.tres", "a.um", "b.dois", "z.novo");
        list.Single(s => s.Package == "a.um").IsActive.Should().BeTrue();
    }

    private static TvStateSnapshot LinkSnapshot(string power = "on", string connection = "hot", string? mode = null) =>
        new(power, null, "tv.app", connection, Now, Mode: mode);

    [Theory]
    [InlineData("on", "hot", null, "ready")]
    [InlineData("unknown", "hibernating", null, "ready")]
    [InlineData("off", "hot", null, "tv_off")]
    [InlineData("on", "waking", null, "tv_standby")]
    [InlineData("on", "disconnected", null, "tv_unresponsive")]
    [InlineData("on", "not_paired", null, "tv_unresponsive")]
    [InlineData("on", "hot", "standby", "tv_standby")]
    [InlineData("on", "hibernating", "sleep", "tv_sleep")]
    [InlineData("on", "hot", "off", "tv_off")]
    [InlineData("on", "disconnected", "sleep", "tv_unresponsive")]
    public void Link_WithAFreshAgent_FollowsWhatTheAgentReportsAboutTheTv(string power, string connection, string? mode, string expected)
    {
        TvLink.Derive(LinkSnapshot(power, connection, mode), agentOnline: true, reportFresh: true)
            .Should().Be(new TvLink(1, expected));
    }

    [Fact]
    public void Link_WithoutAnyTvReport_IsUnresponsive()
    {
        TvLink.Derive(null, agentOnline: true, reportFresh: true).State.Should().Be("tv_unresponsive");
    }

    [Theory]
    [InlineData("on", "hot", null)]
    [InlineData("on", "hot", "sleep")]
    [InlineData("off", "hot", "standby")]
    public void Link_WithAnOfflineAgent_IsPcOffline_NoMatterWhatTheLastTvStateWas(string power, string connection, string? mode)
    {
        TvLink.Derive(LinkSnapshot(power, connection, mode), agentOnline: false, reportFresh: true).State.Should().Be("pc_offline");
        TvLink.Derive(null, agentOnline: false, reportFresh: false).State.Should().Be("pc_offline");
    }

    [Fact]
    public void Link_WithASilentAgent_IsPcOffline_InsteadOfKeepingTheLastTvState()
    {
        TvLink.Derive(LinkSnapshot("on", "hot", "sleep"), agentOnline: true, reportFresh: false).State.Should().Be("pc_offline");
    }

    [Fact]
    public void State_CarriesTheLink_WithoutChangingTheLegacyFields()
    {
        var ready = TvState.From(Snapshot(volume: 33), agentOnline: true);
        ready.Link.Should().Be(new TvLink(1, "ready"));
        ready.Power.Should().Be("on");
        ready.Volume.Should().Be(33);

        TvState.From(Snapshot(), agentOnline: false).Link!.State.Should().Be("pc_offline");
        TvState.From(null, agentOnline: false).Link!.State.Should().Be("pc_offline");
        TvState.From(Snapshot(), agentOnline: true, reportFresh: false).Link!.State.Should().Be("pc_offline");
    }

    [Fact]
    public void State_SerializesTheLinkAsAVersionedObject()
    {
        var json = System.Text.Json.JsonSerializer.Serialize(
            TvState.From(Snapshot(), agentOnline: true), System.Text.Json.JsonSerializerOptions.Web);

        json.Should().Contain("\"link\":{\"version\":1,\"state\":\"ready\"}");
    }

    [Fact]
    public void Audit_TruncatesWhatTheClientControls()
    {
        var entry = CommandAuditEntry.Create(
            Guid.NewGuid(), "pc", "tv.key", "OK", true, null, 12,
            new ClientInfo(new string('1', 100), new string('u', 500)), Now);

        entry.Ip!.Length.Should().Be(CommandAuditEntry.IpMax);
        entry.UserAgent!.Length.Should().Be(CommandAuditEntry.UserAgentMax);
    }
}
