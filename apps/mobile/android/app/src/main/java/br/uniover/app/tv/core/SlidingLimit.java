package br.uniover.app.tv.core;

import java.util.ArrayDeque;
import java.util.function.LongSupplier;

/** At most {@code max} uses in any window of {@code windowMs}. */
public final class SlidingLimit {

    private final int max;
    private final long windowMs;
    private final LongSupplier clock;
    private final ArrayDeque<Long> uses = new ArrayDeque<>();

    public SlidingLimit(int max, long windowMs, LongSupplier clock) {
        this.max = max;
        this.windowMs = windowMs;
        this.clock = clock;
    }

    public synchronized boolean tryUse() {
        long now = clock.getAsLong();
        while (!uses.isEmpty() && now - uses.peek() >= windowMs) {
            uses.poll();
        }
        if (uses.size() >= max) {
            return false;
        }
        uses.add(now);
        return true;
    }
}
