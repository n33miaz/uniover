package br.uniover.app.tv.androidtv;

import java.util.function.LongSupplier;

/**
 * What this phone typed in the field of the TV. The page sends the whole text each time and the TV only inserts and
 * erases, so each change becomes a difference. The TV echoes the field: an echo that is not a step of this typing is a
 * change made by someone else, which stops the typing; from there this phone owns none of the text and erases none of it.
 */
final class TextEntry {

    /** From the text this phone had typed, erase this many characters and insert the rest. */
    record Edit(String from, int erase, String insert) {}

    private final long idleMs;
    private final LongSupplier clock;
    /** What was in the field before this phone typed; {@code null} while the TV has not told. */
    private String before;
    private String from = "";
    private String to = "";
    private long at;
    private boolean typing;
    private boolean interrupted;

    TextEntry(long idleMs, LongSupplier clock) {
        this.idleMs = idleMs;
        this.clock = clock;
    }

    synchronized Edit plan(String text) {
        long now = clock.getAsLong();
        if (now - at > idleMs && common(to, text) == 0) {
            reset();
        }
        at = now;
        from = to;
        to = text;
        typing = true;
        interrupted = false;
        int same = common(from, to);
        return new Edit(from, from.codePointCount(same, from.length()), to.substring(same));
    }

    synchronized boolean interrupted() {
        return interrupted;
    }

    synchronized void done() {
        typing = false;
    }

    /** The connection ended with only part of the change made. */
    synchronized void stoppedAt(String reached) {
        typing = false;
        to = interrupted ? "" : reached;
    }

    synchronized void reset() {
        before = null;
        from = "";
        to = "";
    }

    /** The field as the TV shows it. {@code false} when someone else changed it. */
    synchronized boolean echo(String value) {
        if (from.isEmpty() && to.isEmpty()) {
            before = value;
            return true;
        }
        if (before == null) {
            before = guessBefore(value);
        }
        if (before != null && value.startsWith(before) && isStep(value.substring(before.length()))) {
            return true;
        }
        before = value;
        from = "";
        to = "";
        interrupted = typing;
        return false;
    }

    private String guessBefore(String value) {
        String longest = from.length() > to.length() ? from : to;
        for (int length = longest.length(); length >= 0; length--) {
            for (String text : new String[] { from, to }) {
                if (length <= text.length() && isStep(text.substring(0, length)) && value.endsWith(text.substring(0, length))) {
                    return value.substring(0, value.length() - length);
                }
            }
        }
        return null;
    }

    private boolean isStep(String value) {
        return value.length() >= common(from, to) && (from.startsWith(value) || to.startsWith(value));
    }

    private static int common(String one, String other) {
        int same = 0;
        while (same < one.length() && same < other.length() && one.charAt(same) == other.charAt(same)) {
            same++;
        }
        // Never between the two halves of one character.
        return same > 0 && Character.isHighSurrogate(one.charAt(same - 1)) ? same - 1 : same;
    }
}
