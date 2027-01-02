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
 * again, so they are left alone, also after the app restarts. A refusal on the TV stays until a new pairing. One that
 * only says nothing or gives up rests in memory between a few more openings first, as it may be starting; then it rests
 * long and the token is tried once more.
 */
final class PairAgain {

    /** A TV left alone: since when, and whether somebody refused on it. */
    private static final class Entry {

        final long since;
        final boolean refused;

        Entry(long since, boolean refused) {
            this.since = since;
            this.refused = refused;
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
        if (entry != null && !entry.refused && entry.since > date.getAsLong()) {
            list(certificate, false);
            return true;
        }
        return entry != null && lasts(entry);
    }

    /** {@code true} only after somebody refused on the TV: a long rest is no answer, and it ends by itself. */
    synchronized boolean refused(String certificate) throws TvError {
        Entry entry = loaded().get(certificate);
        return entry != null && entry.refused;
    }

    /** Somebody refused on the TV. */
    synchronized void add(String certificate) throws TvError {
        Entry entry = loaded().get(certificate);
        if (entry == null || !entry.refused) {
            list(certificate, true);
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
            // It was the one try after a long rest. A refusal keeps its own.
            list(certificate, entry.refused);
            return true;
        }
        Silence silence = silences.computeIfAbsent(certificate, any -> new Silence());
        if (on && ++silence.whileOn >= options.silentOpenings) {
            list(certificate, false);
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
        if (entry != null && !entry.refused) {
            remove(certificate);
        }
    }

    synchronized void remove(String certificate) throws TvError {
        silences.remove(certificate);
        if (loaded().remove(certificate) != null) {
            save();
        }
    }

    /** A refusal does not end by time. */
    private boolean lasts(Entry entry) {
        return entry.refused || (entry.since >= 0 && date.getAsLong() - entry.since < options.unansweredRestMs);
    }

    private void list(String certificate, boolean refused) throws TvError {
        silences.remove(certificate);
        loaded().put(certificate, new Entry(date.getAsLong(), refused));
        save();
    }

    /**
     * One TV per line: the certificate, since when and 1 for a refusal. Older versions stored only the certificate. A line
     * with a malformed time is left out.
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
                        read.put(parts[0], new Entry(since, timed && "1".equals(parts[2])));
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
            text.append(' ').append(entry.refused ? 1 : 0).append('\n');
        }
        try {
            file.write(text.toString().getBytes(StandardCharsets.US_ASCII));
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            // Memory still has it, for as long as the app runs.
        }
    }
}
