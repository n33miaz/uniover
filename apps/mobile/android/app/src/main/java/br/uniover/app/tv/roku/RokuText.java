package br.uniover.app.tv.roku;

import java.util.Arrays;
import java.util.function.LongSupplier;

/**
 * What this phone typed in the field of the TV. The page sends the whole text each time and the Roku only adds and erases
 * one character, so each change becomes a difference. The Roku does not tell what the field has: leaving the field, by a
 * key of this phone or by another app in front, starts a new text.
 */
final class RokuText {

    /** Erase this many characters and type the others, one by one. */
    record Edit(int erase, int[] insert) {}

    private final long idleMs;
    private final LongSupplier clock;
    private final StringBuilder typed = new StringBuilder();
    private String app;
    private long at;

    RokuText(long idleMs, LongSupplier clock) {
        this.idleMs = idleMs;
        this.clock = clock;
    }

    Edit plan(String text) {
        int[] now = typed.codePoints().toArray();
        int[] next = text.codePoints().toArray();
        int same = 0;
        while (same < now.length && same < next.length && now[same] == next[same]) {
            same++;
        }
        long time = clock.getAsLong();
        if (same == 0 && time - at > idleMs) {
            typed.setLength(0);
            now = new int[0];
        }
        at = time;
        return new Edit(now.length - same, Arrays.copyOfRange(next, same, next.length));
    }

    void erased() {
        typed.setLength(typed.offsetByCodePoints(typed.length(), -1));
    }

    void added(int character) {
        typed.appendCodePoint(character);
    }

    void leave() {
        typed.setLength(0);
    }

    /** The app in front, {@code null} when the Roku did not say. */
    void inApp(String now) {
        if (now != null && !now.equals(app)) {
            leave();
            app = now;
        }
    }
}
