package br.uniover.app.tv.core;

import java.security.GeneralSecurityException;
import java.util.Arrays;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Encrypts what the app keeps on disk. The key comes from the subclass and never leaves it. */
public abstract class Vault {

    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BYTES = 16;

    protected abstract SecretKey key() throws GeneralSecurityException;

    public final byte[] seal(byte[] plain) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = cipher.getIV();
        byte[] sealed = cipher.doFinal(plain);
        byte[] all = Arrays.copyOf(iv, iv.length + sealed.length);
        System.arraycopy(sealed, 0, all, iv.length, sealed.length);
        return all;
    }

    /** {@link AEADBadTagException} when these bytes will never open with this key; any other failure may pass. */
    public final byte[] open(byte[] sealed) throws GeneralSecurityException {
        // Checked here: for these the Android Keystore throws what it also throws for a failure that passes.
        if (sealed.length < IV_BYTES + TAG_BYTES) {
            throw new AEADBadTagException("too short");
        }
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(TAG_BYTES * Byte.SIZE, sealed, 0, IV_BYTES));
        return cipher.doFinal(sealed, IV_BYTES, sealed.length - IV_BYTES);
    }
}
