package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.SealedFile;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.Vault;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * The TVs, by certificate, that did not accept the token of this phone. Another opening could put "Allow" on the screen
 * again, so they are left alone, also after the app restarts, until somebody pairs.
 */
final class PairAgain {

    private final SealedFile file;
    private Set<String> certificates;

    PairAgain(File file, Vault vault) {
        this.file = new SealedFile(file, vault);
    }

    synchronized boolean has(String certificate) throws TvError {
        return loaded().contains(certificate);
    }

    synchronized void add(String certificate) throws TvError {
        if (loaded().add(certificate)) {
            save();
        }
    }

    synchronized void remove(String certificate) throws TvError {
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
