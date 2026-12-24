package br.uniover.app.tv.androidtv;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import javax.security.auth.x500.X500Principal;

/** A key made in the Android Keystore: it signs the TLS handshake and cannot be read, not even by the app. */
final class KeystoreIdentity implements TlsIdentity.Source {

    private static final String STORE = "AndroidKeyStore";
    private static final String ALIAS = "uniover.tv.android";

    @Override
    public synchronized TlsIdentity get() throws GeneralSecurityException {
        KeyStore store = KeyStore.getInstance(STORE);
        try {
            store.load(null);
        } catch (IOException e) {
            throw new GeneralSecurityException("no keystore");
        }
        if (!store.containsAlias(ALIAS)) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, STORE);
            generator.initialize(spec());
            generator.generateKeyPair();
        }
        return new TlsIdentity((PrivateKey) store.getKey(ALIAS, null), (X509Certificate) store.getCertificate(ALIAS));
    }

    /**
     * TLS hands the key a digest that is already made, and with PSS a block that is already padded, so the key also
     * allows "no digest" and "no padding".
     */
    private static KeyGenParameterSpec spec() {
        return new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(AndroidTvFamily.KEY_BITS)
            .setCertificateSubject(new X500Principal("CN=" + AndroidTvFamily.CLIENT_NAME))
            .setDigests(
                KeyProperties.DIGEST_NONE,
                KeyProperties.DIGEST_SHA256,
                KeyProperties.DIGEST_SHA384,
                KeyProperties.DIGEST_SHA512
            )
            .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1, KeyProperties.SIGNATURE_PADDING_RSA_PSS)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE, KeyProperties.ENCRYPTION_PADDING_RSA_PKCS1)
            .setRandomizedEncryptionRequired(false)
            .build();
    }
}
