package br.uniover.app.tv.androidtv;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.function.LongSupplier;

/**
 * What this phone typed in the field of the TV. The page sends the whole text each time and the TV only inserts and
 * erases, so each change becomes a difference. The TV echoes the field, in order and sometimes late: an echo that is not
 * a step of this typing, or that comes from another field, is a change made by someone else, which stops the typing; from
 * there this phone owns none of the text and erases none of it.
 */
final class TextEntry {

    /** From the text this phone had typed, erase this many characters and insert the rest. */
    record Edit(String from, int erase, String insert) {}

    /** One change of the text, and when it began. */
    private record Change(String from, String to, long at) {

        boolean has(String step) {
            return step.length() >= common(from, to) && (from.startsWith(step) || to.startsWith(step));
        }
    }

    /** How long the echoes of a change may still come after the next one began. */
    static final long LATE_MS = 5_000;

    private final long idleMs;
    private final LongSupplier clock;
    /** The changes before the last one whose echoes may still come, oldest first. */
    private final Deque<Change> earlier = new ArrayDeque<>();
    /** What was in the field before this phone typed; {@code null} while the TV has not told. */
    private String before;
    private Change last = new Change("", "", 0);
    /** The number the TV gives to the field in focus; 0 while this connection has not told. */
    private int field;
    private long at;
    private boolean typing;
    private boolean interrupted;

    TextEntry(long idleMs, LongSupplier clock) {
        this.idleMs = idleMs;
        this.clock = clock;
    }

    synchronized Edit plan(String text) {
        long now = clock.getAsLong();
        if (now - at > idleMs && common(last.to(), text) == 0) {
            reset();
        }
        at = now;
        if (!last.from().equals(last.to())) {
            earlier.add(last);
        }
        forgetLate();
        String from = last.to();
        last = new Change(from, text, now);
        typing = true;
        interrupted = false;
        int same = common(from, text);
        return new Edit(from, from.codePointCount(same, from.length()), text.substring(same));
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
        last = new Change(last.from(), interrupted ? "" : reached, last.at());
    }

    /** What the old connection had not echoed never comes, and the new one may number the same field in another way. */
    synchronized void reconnected() {
        earlier.clear();
        field = 0;
    }

    synchronized void reset() {
        before = null;
        start();
    }

    private void start() {
        earlier.clear();
        last = new Change("", "", at);
    }

    /** The field as the TV shows it, with its number. {@code false} when someone else changed it. */
    synchronized boolean echo(String value, int number) {
        boolean another = number != 0 && field != 0 && number != field;
        field = number == 0 ? field : number;
        forgetLate();
        if (last.from().isEmpty() && last.to().isEmpty() && earlier.isEmpty()) {
            before = value;
            return true;
        }
        if (before == null && !another) {
            before = guessBefore(value);
        }
        if (!another && before != null && value.startsWith(before) && isStep(value.substring(before.length()))) {
            return true;
        }
        before = value;
        start();
        interrupted = typing;
        return false;
    }

    private void forgetLate() {
        long now = clock.getAsLong();
        earlier.removeIf(change -> now - change.at() > LATE_MS);
    }

    /** The echoes come in order: one that belongs to a change ends the wait for the changes before it. */
    private boolean isStep(String step) {
        for (Change change : List.copyOf(earlier)) {
            if (change.has(step)) {
                while (earlier.peek() != change) {
                    earlier.remove();
                }
                if (change.to().equals(step)) {
                    earlier.remove();
                }
                return true;
            }
        }
        if (!last.has(step)) {
            return false;
        }
        earlier.clear();
        return true;
    }

    private String guessBefore(String value) {
        List<Change> changes = new ArrayList<>(earlier);
        changes.add(last);
        int longest = changes.stream().mapToInt(change -> Math.max(change.from().length(), change.to().length())).max().getAsInt();
        for (int length = longest; length >= 0; length--) {
            for (Change change : changes) {
                for (String text : new String[] { change.from(), change.to() }) {
                    if (length > text.length()) {
                        continue;
                    }
                    String step = text.substring(0, length);
                    if (change.has(step) && value.endsWith(step)) {
                        return value.substring(0, value.length() - length);
                    }
                }
            }
        }
        return null;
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
