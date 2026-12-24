package br.uniover.app.tv.core;

/** The state of a paired TV as the page sees it. */
public final class TvStatus {

    public final boolean reachable;
    public final boolean needsPairing;
    public final TvState state;

    TvStatus(boolean reachable, boolean needsPairing, TvState state) {
        this.reachable = reachable;
        this.needsPairing = needsPairing;
        this.state = state;
    }
}
