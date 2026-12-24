package br.uniover.app.tv.androidtv;

import java.util.function.LongSupplier;

/** What this phone knows of one TV and that outlives a connection. */
final class TvMemory {

    /** A TV refuses a phone it knows for a moment while it starts: only refusals that repeat, this far apart, count. */
    static final int REFUSALS = 3;
    static final long REFUSAL_GAP_MS = 30_000;
    /** The power button is a toggle: pressed again this soon, it would turn on a TV that is still going off. */
    static final long POWER_REPEAT_MS = 10_000;

    /** The field on the TV still has what was typed before the connection dropped. */
    final TextEntry entry;
    private final LongSupplier clock;
    private Long poweredAt;
    private Long refusedAt;
    private int refusals;

    TvMemory(long textIdleMs, LongSupplier clock) {
        this.clock = clock;
        entry = new TextEntry(textIdleMs, clock);
    }

    /** The TV refused the certificate of this phone. {@code true} when it insists: the phone is not paired any more. */
    synchronized boolean refused() {
        long now = clock.getAsLong();
        if (refusedAt == null || now - refusedAt >= REFUSAL_GAP_MS) {
            refusals++;
            refusedAt = now;
        }
        return refusals >= REFUSALS;
    }

    synchronized void accepted() {
        refusals = 0;
        refusedAt = null;
    }

    synchronized void poweredOff() {
        poweredAt = clock.getAsLong();
    }

    synchronized boolean justPoweredOff() {
        return poweredAt != null && clock.getAsLong() - poweredAt < POWER_REPEAT_MS;
    }
}
