using UniOver.Modules.Tv.Adapters;

namespace UniOver.Modules.Tv.Tests.Adapters;

public sealed class TvWatchIndexTests
{
    private static readonly Guid TvA = Guid.NewGuid();
    private static readonly Guid TvB = Guid.NewGuid();

    [Fact]
    public void Watch_registers_both_views()
    {
        var index = new TvWatchIndex();

        index.Watch(TvA, "pc1", "ok");

        Assert.True(index.IsWatching(TvA, "pc1"));
        Assert.True(index.TryGet("pc1", out var entry));
        Assert.Equal(new TvWatchIndex.Entry(TvA, "ok"), entry);
        Assert.Equal(["pc1"], index.Agents());
    }

    [Fact]
    public void Watch_replaces_agent_of_same_tv()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.Watch(TvA, "pc2", null);

        Assert.False(index.IsWatching(TvA, "pc1"));
        Assert.False(index.TryGet("pc1", out _));
        Assert.True(index.IsWatching(TvA, "pc2"));
        Assert.Equal(["pc2"], index.Agents());
    }

    [Fact]
    public void Watch_moves_agent_taken_by_another_tv()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.Watch(TvB, "pc1", "down");

        Assert.False(index.IsWatching(TvA, "pc1"));
        Assert.True(index.IsWatching(TvB, "pc1"));
        Assert.True(index.TryGet("pc1", out var entry));
        Assert.Equal(TvB, entry.TvId);
        Assert.Equal(["pc1"], index.Agents());
    }

    [Fact]
    public void Watch_same_pair_twice_keeps_single_entry_with_new_link()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.Watch(TvA, "pc1", "down");

        Assert.Equal(["pc1"], index.Agents());
        Assert.True(index.TryGet("pc1", out var entry));
        Assert.Equal("down", entry.LinkState);
    }

    [Fact]
    public void Agent_slug_is_case_sensitive()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", null);

        Assert.False(index.IsWatching(TvA, "PC1"));
        Assert.False(index.TryGet("PC1", out _));
    }

    [Fact]
    public void TryUpdateKnownLink_updates_only_for_the_watched_pair()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        Assert.True(index.TryUpdateKnownLink(TvA, "pc1", "down"));
        Assert.True(index.TryGet("pc1", out var entry));
        Assert.Equal("down", entry.LinkState);

        Assert.False(index.TryUpdateKnownLink(TvB, "pc1", "ok"));
        Assert.False(index.TryUpdateKnownLink(TvA, "pc2", "ok"));
        Assert.True(index.TryGet("pc1", out entry));
        Assert.Equal("down", entry.LinkState);
    }

    [Fact]
    public void TryUpdateKnownLink_accepts_same_state_and_null()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        Assert.True(index.TryUpdateKnownLink(TvA, "pc1", "ok"));
        Assert.True(index.TryUpdateKnownLink(TvA, "pc1", null));
        Assert.True(index.TryGet("pc1", out var entry));
        Assert.Null(entry.LinkState);
    }

    [Fact]
    public void RemoveOtherAgents_with_null_forgets_any_agent_of_the_tv()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.RemoveOtherAgents(TvA, null);

        Assert.Empty(index.Agents());
        Assert.False(index.IsWatching(TvA, "pc1"));
    }

    [Fact]
    public void RemoveOtherAgents_keeps_the_same_agent()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.RemoveOtherAgents(TvA, "pc1");

        Assert.True(index.IsWatching(TvA, "pc1"));
        Assert.Equal(["pc1"], index.Agents());
    }

    [Fact]
    public void RemoveOtherAgents_on_unwatched_tv_is_noop()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.RemoveOtherAgents(TvB, null);

        Assert.True(index.IsWatching(TvA, "pc1"));
    }

    [Fact]
    public void DetachOtherTv_forgets_agent_owned_by_another_tv()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.DetachOtherTv(TvB, "pc1");

        Assert.Empty(index.Agents());
        Assert.False(index.IsWatching(TvA, "pc1"));
    }

    [Fact]
    public void DetachOtherTv_keeps_own_and_unknown_agents()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");

        index.DetachOtherTv(TvA, "pc1");
        index.DetachOtherTv(TvB, "unknown");

        Assert.True(index.IsWatching(TvA, "pc1"));
        Assert.Equal(["pc1"], index.Agents());
    }

    [Fact]
    public void SetLinkState_replaces_entry_keeping_tv()
    {
        var index = new TvWatchIndex();
        index.Watch(TvA, "pc1", "ok");
        Assert.True(index.TryGet("pc1", out var entry));

        index.SetLinkState("pc1", entry, "down");

        Assert.True(index.TryGet("pc1", out var updated));
        Assert.Equal(new TvWatchIndex.Entry(TvA, "down"), updated);
        Assert.True(index.IsWatching(TvA, "pc1"));
    }
}
