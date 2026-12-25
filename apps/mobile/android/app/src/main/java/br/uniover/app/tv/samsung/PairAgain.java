package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.SealedFile;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.Vault;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.function.LongSupplier;

/**
 * The TVs, by certificate, that did not accept the token of this phone. Another opening could put "Allow" on the screen
 * again, so they are left alone, also after the app restarts, until somebody pairs. One that only says nothing rests in
 * memory between a few more openings first: it may be starting.
 */
final class PairAgain {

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
    private final Map<String, Silence> silences = new HashMap<>();
    private Set<String> certificates;

    PairAgain(File file, Vault vault, SamsungOptions options, LongSupplier clock) {
        this.file = new SealedFile(file, vault);
        this.options = options;
        this.clock = clock;
    }

    synchronized boolean has(String certificate) throws TvError {
        return loaded().contains(certificate);
    }

    synchronized void add(String certificate) throws TvError {
        if (loaded().add(certificate)) {
            save();
        }
    }

    synchronized boolean rests(String certificate) {
        Silence silence = silences.get(certificate);
        return silence != null && clock.getAsLong() < silence.restUntil;
    }

    /** One more opening without an answer. {@code true} when it was the last one before a new pairing. */
    synchronized boolean silent(String certificate, boolean on) throws TvError {
        Silence silence = silences.computeIfAbsent(certificate, any -> new Silence());
        if (on && ++silence.whileOn >= options.silentOpenings) {
            silences.remove(certificate);
            add(certificate);
            return true;
        }
        long[] rests = options.silentRestMs;
        silence.restUntil = clock.getAsLong() + rests[Math.min(silence.openings, rests.length - 1)];
        silence.openings++;
        return false;
    }

    synchronized void accepted(String certificate) {
        silences.remove(certificate);
    }

    synchronized void remove(String certificate) throws TvError {
        silences.remove(certificate);
        if (loaded().remove(certificate)) {
            save();
        }
    }

    private Set<String> loaded() throws TvError {
        if (certificates == null) {
            try {
                byte[] plain = file.read();
                String text = plain == null ? "" : new String(plain, StandardCharsets.US_ASCII);
                certificates = new HashSet<>(Arrays.asList(text.split("\n")));
            } catch (IOException | GeneralSecurityException e) {
                throw new TvError(TvError.FAILED);
            }
        }
        return certificates;
    }

    private void save() {
        try {
            file.write(String.join("\n", certificates).getBytes(StandardCharsets.US_ASCII));
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            // Memory still has it, for as long as the app runs.
        }
    }
}
