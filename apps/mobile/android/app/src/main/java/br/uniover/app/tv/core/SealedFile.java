package br.uniover.app.tv.core;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.GeneralSecurityException;

/** One encrypted file, replaced as a whole. */
public final class SealedFile {

    private final File file;
    private final Vault vault;

    public SealedFile(File file, Vault vault) {
        this.file = file;
        this.vault = vault;
    }

    /** {@code null} when there is none or it can no longer be opened (the key is gone, the file is damaged). */
    public byte[] read() {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] part = new byte[4096];
            for (int count = in.read(part); count >= 0; count = in.read(part)) {
                bytes.write(part, 0, count);
            }
            return vault.open(bytes.toByteArray());
        } catch (IOException | GeneralSecurityException e) {
            return null;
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
