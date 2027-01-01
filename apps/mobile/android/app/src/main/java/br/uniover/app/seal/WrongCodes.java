package br.uniover.app.seal;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * How many wrong codes each delivery had, whatever the window they were typed in. One for the whole run of the app, only in
 * memory, and only used on the main thread.
 */
public final class WrongCodes {

    /** The wrong code that ends a delivery. */
    static final int TRIES = 5;
    /** The deliveries that are remembered: past it, the one without a wrong code for longer leaves. */
    static final int DELIVERIES = 64;
    /** How long after its last wrong code a delivery is remembered: well over its life of 5 minutes. */
    static final long KEEP_MS = 60 * 60_000;

    private record Count(int wrong, long at) {}

    private final LongSupplier clock;
    /** From the oldest wrong code to the newest. */
    private final Map<String, Count> counts = new LinkedHashMap<>();

    public WrongCodes(LongSupplier clock) {
        this.clock = clock;
    }

    boolean isRefused(String delivery) {
        forgetOld();
        Count count = counts.get(delivery);
        return count != null && count.wrong() >= TRIES;
    }

    /** Counts one more. {@code true} when it was the last that the delivery could have. */
    boolean add(String delivery) {
        forgetOld();
        Count before = counts.remove(delivery);
        int wrong = before == null ? 1 : before.wrong() + 1;
        counts.put(delivery, new Count(wrong, clock.getAsLong()));
        if (counts.size() > DELIVERIES) {
            Iterator<String> oldest = counts.keySet().iterator();
            oldest.next();
            oldest.remove();
        }
        return wrong >= TRIES;
    }

    private void forgetOld() {
        counts.values().removeIf(count -> clock.getAsLong() - count.at() > KEEP_MS);
    }
}
