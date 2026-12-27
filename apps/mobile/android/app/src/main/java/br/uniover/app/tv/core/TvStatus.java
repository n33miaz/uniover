package br.uniover.app.tv.core;

/** The state of a paired TV as the page sees it. */
public final class TvStatus {

    public final boolean reachable;
    public final boolean needsPairing;
    public final TvState state;
    /**
     * What the TV lets this phone do by its debugging port: {@code granted}, {@code missing} or {@code pending} (its notice
     * waits for the person). {@code null} when the family has nothing to ask.
     */
    public final String adb;
    /** How a TV whose power is {@code off} is: {@code standby} or {@code off}; {@code null} for any other. */
    public final String mode;

    TvStatus(boolean reachable, boolean needsPairing, TvState state, String adb) {
        this(reachable, needsPairing, state, adb, null);
    }

    TvStatus(boolean reachable, boolean needsPairing, TvState state, String adb, String mode) {
        this.reachable = reachable;
        this.needsPairing = needsPairing;
        this.state = state;
        this.adb = adb;
        this.mode = mode;
    }
}
