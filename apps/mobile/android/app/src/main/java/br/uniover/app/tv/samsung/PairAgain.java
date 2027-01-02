package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.SealedFile;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.Vault;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HashMap;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * The TVs, by certificate, that did not accept the token of this phone. Another opening could put "Allow" on the screen
 * again, so they are left alone, also after the app restarts. One refusal may be a slip, or a TV that was starting: after
 * the long rest the token is tried once more, and only a refusal of that session too stays until a new pairing. One that
 * only says nothing or gives up rests in memory between a few more openings first, as it may be starting; then it rests
 * long and the token is tried once more.
 */
final class PairAgain {

    /** A TV left alone: since when, and how many sessions it refused. */
    private static final class Entry {

        final long since;
        final int refusals;

        Entry(long since, int refusals) {
            this.since = since;
            this.refusals = refusals;
        }
    }

    /** The {@link Entry#since} of a line stored without it, by an older version of the app: its rest is over. */
    private static final long UNKNOWN = -1;

    /** The openings in a row without an answer. */
    private static final class Silence {

        int openings;
        int whileOn;
        long restUntil;
    }

    private final SealedFile file;
    private final SamsungOptions options;
    /** In milliseconds. Only goes forward, also while the phone sleeps. */
    private final LongSupplier clock;
    /** In milliseconds, for what is stored: see {@link SamsungOptions#date}. */
    private final LongSupplier date;
    private final Map<String, Silence> silences = new HashMap<>();
    private Map<String, Entry> entries;

    PairAgain(File file, Vault vault, SamsungOptions options, LongSupplier clock) {
        this(file, vault, options, clock, clock);
    }

    PairAgain(File file, Vault vault, SamsungOptions options, LongSupplier clock, LongSupplier date) {
        this.file = new SealedFile(file, vault);
        this.options = options;
        this.clock = clock;
        this.date = date;
    }

    /**
     * {@code true} while the TV is left alone, after a refusal or during its long rest: it is not opened. When the date was
     * set back to before the rest, nothing tells how much of it passed: it starts over, so it still ends.
     */
    synchronized boolean has(String certificate) throws TvError {
        Entry entry = loaded().get(certificate);
        if (entry != null && !isFinal(entry) && entry.since > date.getAsLong()) {
            list(certificate, entry.refusals);
            return true;
        }
        return entry != null && lasts(entry);
    }

    /** {@code true} only while a refusal on the TV counts: a long rest is no answer, and it ends by itself. */
    synchronized boolean refused(String certificate) throws TvError {
        Entry entry = loaded().get(certificate);
        return entry != null && entry.refusals > 0 && lasts(entry);
    }

    /** Somebody refused on the TV. Another refusal before the end of the rest is of the same session. */
    synchronized void add(String certificate) throws TvError {
        Entry entry = loaded().get(certificate);
        if (entry == null || entry.refusals == 0 || !lasts(entry)) {
            list(certificate, entry == null ? 1 : entry.refusals + 1);
        }
    }

    synchronized boolean rests(String certificate) {
        Silence silence = silences.get(certificate);
        return silence != null && clock.getAsLong() < silence.restUntil;
    }

    /** One more opening without an answer. {@code true} when a long rest starts. */
    synchronized boolean silent(String certificate, boolean on) throws TvError {
        Entry entry = loaded().get(certificate);
        if (entry != null) {
            // It was the one try after a long rest. It said nothing, so no refusal is added.
            list(certificate, entry.refusals);
            return true;
        }
        Silence silence = silences.computeIfAbsent(certificate, any -> new Silence());
        if (on && ++silence.whileOn >= options.silentOpenings) {
            list(certificate, 0);
            return true;
        }
        long[] rests = options.silentRestMs;
        silence.restUntil = clock.getAsLong() + rests[Math.min(silence.openings, rests.length - 1)];
        silence.openings++;
        return false;
    }

    /** The TV gave up its question: one more opening without an answer, and time for the question to leave the screen. */
    synchronized boolean gaveUp(String certificate) throws TvError {
        if (silent(certificate, true)) {
            return true;
        }
        Silence silence = silences.get(certificate);
        silence.restUntil = Math.max(silence.restUntil, clock.getAsLong() + options.gaveUpRestMs);
        return false;
    }

    synchronized void accepted(String certificate) throws TvError {
        silences.remove(certificate);
        Entry entry = loaded().get(certificate);
        // A refusal that just came, of another connection, stays.
        if (entry != null && (entry.refusals == 0 || !lasts(entry))) {
            remove(certificate);
        }
    }

    synchronized void remove(String certificate) throws TvError {
        silences.remove(certificate);
        if (loaded().remove(certificate) != null) {
            save();
        }
    }

    /** Refused in enough separate sessions: it does not end by time. */
    private boolean isFinal(Entry entry) {
        return entry.refusals >= options.refusals;
    }

    private boolean lasts(Entry entry) {
        return isFinal(entry) || (entry.since >= 0 && date.getAsLong() - entry.since < options.unansweredRestMs);
    }

    private void list(String certificate, int refusals) throws TvError {
        silences.remove(certificate);
        loaded().put(certificate, new Entry(date.getAsLong(), refusals));
        save();
    }

    /**
     * One TV per line: the certificate, since when and how many sessions refused. Older versions stored only the certificate, or
     * at most 1. A line with a malformed number is left out.
     */
    private Map<String, Entry> loaded() throws TvError {
        if (entries == null) {
            try {
                byte[] plain = file.read();
                String text = plain == null ? "" : new String(plain, StandardCharsets.US_ASCII);
                Map<String, Entry> read = new HashMap<>();
                for (String line : text.split("\n")) {
                    String[] parts = line.split(" ");
                    boolean timed = parts.length == 3;
                    try {
                        long since = timed ? Long.parseLong(parts[1]) : UNKNOWN;
                        read.put(parts[0], new Entry(since, timed ? Integer.parseInt(parts[2]) : 0));
                    } catch (NumberFormatException e) {
                        // The other lines still count.
                    }
                }
                read.remove("");
                entries = read;
            } catch (IOException | GeneralSecurityException e) {
                throw new TvError(TvError.FAILED);
            }
        }
        return entries;
    }

    private void save() {
        StringBuilder text = new StringBuilder();
        for (Map.Entry<String, Entry> tv : entries.entrySet()) {
            Entry entry = tv.getValue();
            text.append(tv.getKey()).append(' ').append(entry.since);
            text.append(' ').append(entry.refusals).append('\n');
        }
        try {
            file.write(text.toString().getBytes(StandardCharsets.US_ASCII));
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            // Memory still has it, for as long as the app runs.
        }
    }
}
