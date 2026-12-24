package br.uniover.app.tv.adb;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.interfaces.RSAPublicKey;

/** The key of this phone for the debugging port, made in the Android Keystore: it signs and cannot be read. */
final class KeystoreAdbKey implements AdbKey.Source {

    private static final String STORE = "AndroidKeyStore";
    private static final String ALIAS = "uniover.tv.adb";

    @Override
    public synchronized AdbKey get() throws GeneralSecurityException {
        KeyStore store = KeyStore.getInstance(STORE);
        try {
            store.load(null);
        } catch (IOException e) {
            throw new GeneralSecurityException("no keystore");
        }
        // When the keystore fails, getKey throws: only a key that is not there is made.
        if (store.getKey(ALIAS, null) == null) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, STORE);
            // The digest of the protocol comes ready, so the key signs what it is given.
            generator.initialize(
                new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setKeySize(AdbKey.BITS)
                    .setDigests(KeyProperties.DIGEST_NONE)
                    .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .build()
            );
            generator.generateKeyPair();
        }
        PrivateKey key = (PrivateKey) store.getKey(ALIAS, null);
        Certificate certificate = store.getCertificate(ALIAS);
        if (key == null || certificate == null) {
            throw new GeneralSecurityException("not read");
        }
        return new AdbKey(key, (RSAPublicKey) certificate.getPublicKey());
    }
}
