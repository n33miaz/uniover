package br.uniover.app.tv.adb;

import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPublicKey;

/** The key of the tests: the Android Keystore does not exist in the JVM. */
final class SoftwareKey {

    private static AdbKey key;

    private SoftwareKey() {}

    static synchronized AdbKey get() throws GeneralSecurityException {
        if (key == null) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(AdbKey.BITS);
            KeyPair pair = generator.generateKeyPair();
            key = new AdbKey(pair.getPrivate(), (RSAPublicKey) pair.getPublic());
        }
        return key;
    }
}
