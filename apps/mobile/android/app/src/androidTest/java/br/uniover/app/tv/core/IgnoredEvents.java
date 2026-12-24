package br.uniover.app.tv.core;

/** For the tests that look at what reached the TV, not at what the session tells. */
public final class IgnoredEvents implements TvLink.Listener {

    @Override
    public void onState(TvState state) {}

    @Override
    public void onClosed(TvError why) {}
}
