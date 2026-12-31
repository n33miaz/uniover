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
    /**
     * After a request to turn the TV on, what the TV itself said at the end: {@code on}, {@code still_off} or {@code unknown}.
     * {@code null} in any other status.
     */
    public final String turnOn;

    TvStatus(boolean reachable, boolean needsPairing, TvState state, String adb) {
        this(reachable, needsPairing, state, adb, null);
    }

    TvStatus(boolean reachable, boolean needsPairing, TvState state, String adb, String mode) {
        this(reachable, needsPairing, state, adb, mode, null);
    }

    private TvStatus(boolean reachable, boolean needsPairing, TvState state, String adb, String mode, String turnOn) {
        this.reachable = reachable;
        this.needsPairing = needsPairing;
        this.state = state;
        this.adb = adb;
        this.mode = mode;
        this.turnOn = turnOn;
    }

    TvStatus turnedOn(TvLook last) {
        String told = switch (last) {
            case ON -> "on";
            case STANDBY -> "still_off";
            case ANSWERS, SILENT, NOTHING -> "unknown";
        };
        return new TvStatus(reachable, needsPairing, state, adb, mode, told);
    }
}
