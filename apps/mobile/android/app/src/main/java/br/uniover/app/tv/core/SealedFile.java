package br.uniover.app.tv.core;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.GeneralSecurityException;
import javax.crypto.AEADBadTagException;

/** One encrypted file, replaced as a whole. */
public final class SealedFile {

    private final File file;
    private final Vault vault;

    public SealedFile(File file, Vault vault) {
        this.file = file;
        this.vault = vault;
    }

    /**
     * {@code null} when there is none. One that will never open again (the key is gone, the file is damaged) is set aside
     * and counts as none. Any other failure is thrown and may pass: the file is still good, so nothing may replace it.
     */
    public byte[] read() throws IOException, GeneralSecurityException {
        if (!file.exists()) {
            return null;
        }
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (InputStream in = new FileInputStream(file)) {
            byte[] part = new byte[4096];
            for (int count = in.read(part); count >= 0; count = in.read(part)) {
                bytes.write(part, 0, count);
            }
        }
        try {
            return vault.open(bytes.toByteArray());
        } catch (AEADBadTagException e) {
            if (!file.renameTo(new File(file.getPath() + ".unreadable"))) {
                throw new IOException("not set aside");
            }
            return null;
        } catch (RuntimeException e) {
            // The Android Keystore also reports its failures this way.
            throw new GeneralSecurityException("no keystore");
        }
    }

    public void write(byte[] plain) throws IOException, GeneralSecurityException {
        File next = new File(file.getPath() + ".new");
        try (FileOutputStream out = new FileOutputStream(next)) {
            out.write(vault.seal(plain));
            out.getFD().sync();
        }
        if (!next.renameTo(file)) {
            throw new IOException("not replaced");
        }
    }
}
