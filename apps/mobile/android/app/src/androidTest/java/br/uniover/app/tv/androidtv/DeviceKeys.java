package br.uniover.app.tv.androidtv;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.security.KeyStore;
import java.security.NoSuchAlgorithmException;
import java.security.Provider;
import java.security.Security;
import java.security.cert.Certificate;

/**
 * The key file of the fake Samsung TV. The JVM tests make it with the keytool of the JDK and read it as "JKS", which the
 * JDK also uses for PKCS #12. Android has neither, so this writes a PKCS #12 file and reads "JKS" the same way.
 */
public final class DeviceKeys implements AutoCloseable {

    private static final String NAME = "DeviceKeys";

    public DeviceKeys(File file, String password) throws Exception {
        Security.addProvider(new Jks(KeyStore.getInstance("PKCS12").getProvider()));
        TlsIdentity identity = FakeAndroidTv.newIdentity("Test TV");
        KeyStore store = KeyStore.getInstance("PKCS12");
        store.load(null, null);
        Certificate[] chain = { identity.certificate() };
        store.setKeyEntry("tv", identity.key(), password.toCharArray(), chain);
        try (OutputStream out = new FileOutputStream(file)) {
            store.store(out, password.toCharArray());
        }
    }

    @Override
    public void close() {
        Security.removeProvider(NAME);
    }

    private static final class Jks extends Provider {

        Jks(Provider pkcs12) {
            super(NAME, 1, "PKCS #12 under the name JKS");
            Service real = pkcs12.getService("KeyStore", "PKCS12");
            putService(
                new Service(this, "KeyStore", "JKS", real.getClassName(), null, null) {
                    @Override
                    public Object newInstance(Object parameter) throws NoSuchAlgorithmException {
                        return real.newInstance(parameter);
                    }
                }
            );
        }
    }
}
