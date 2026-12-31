package br.uniover.app.tv.core;

import java.util.function.LongSupplier;

/** What is left of the time given to a request. Each wait inside it takes its own limit or this, whichever is shorter. */
public final class TimeLeft {

    /** For what has no limit beyond the one of each wait. */
    public static final TimeLeft NO_LIMIT = new TimeLeft(() -> 0, Long.MAX_VALUE);

    private final LongSupplier clock;
    /** By {@link #clock}. */
    final long until;

    public TimeLeft(LongSupplier clock, long until) {
        this.clock = clock;
        this.until = until;
    }

    public long ms() {
        return Math.max(0, until - clock.getAsLong());
    }

    public boolean ended() {
        return ms() == 0;
    }

    /** For a wait that takes 0 as no wait at all. */
    public long atMost(long ms) {
        return Math.min(ms, ms());
    }

    /** For a connection, which takes 0 as no limit: with no time left none is made. */
    public int toConnect(int ms) throws TvError {
        int left = (int) atMost(ms);
        if (left <= 0) {
            throw new TvError(TvError.UNREACHABLE);
        }
        return left;
    }
}
