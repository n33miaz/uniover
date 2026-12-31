package br.uniover.app.tv.core;

/** For the tests of a family whose request to turn a TV on ends before its time. */
public final class CancelledWake {

    private CancelledWake() {}

    /** What another command, leaving the page or hiding the app does to a request that still has time. */
    public static void cancel(TimeLeft left) {
        left.end(TvError.CANCELLED);
    }
}
