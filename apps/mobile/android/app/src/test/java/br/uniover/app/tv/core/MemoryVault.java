package br.uniover.app.tv.core;

import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** The vault of the tests: the same cipher with a key that lives only in this process. */
public class MemoryVault extends Vault {

    private final SecretKey key;

    public MemoryVault() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        key = new SecretKeySpec(bytes, "AES");
    }

    @Override
    protected SecretKey key() {
        return key;
    }
}
