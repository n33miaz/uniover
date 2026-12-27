package br.uniover.app.tv.core;

/** Follows one connection of a lane; what an old one still says is not the state of the TV any more. */
final class LinkWatcher implements TvLink.Listener {

    private final TvSessions.Lane lane;
    /** Missing while the connection is still opening. */
    volatile TvLink link;
    volatile TvState state = TvState.UNKNOWN;
    /** The last power of {@link #state} that counted: a state that only changes the volume repeats an old one. */
    String power;

    LinkWatcher(TvSessions.Lane lane) {
        this.lane = lane;
    }

    @Override
    public void onState(TvState now) {
        state = now;
        if (lane.hears(this)) {
            lane.publish();
        }
    }

    @Override
    public void onClosed(TvError why) {
        if (lane.lost(this, why)) {
            lane.publish();
        }
    }
}
