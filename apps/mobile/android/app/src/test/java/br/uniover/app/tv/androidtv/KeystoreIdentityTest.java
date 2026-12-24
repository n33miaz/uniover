package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertThrows;

import java.io.InputStream;
import java.io.OutputStream;
import java.security.Key;
import java.security.KeyStoreSpi;
import java.security.Provider;
import java.security.Security;
import java.security.UnrecoverableKeyException;
import java.security.cert.Certificate;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class KeystoreIdentityTest {

    private static final String STORE = "AndroidKeyStore";

    @Before
    public void setUp() {
        Security.addProvider(new FailingProvider());
    }

    @After
    public void tearDown() {
        Security.removeProvider(STORE);
    }

    /** Making a key under the same alias would replace the one the TVs know. */
    @Test
    public void aTemporaryKeystoreFailureNeverMakesAnotherKey() {
        assertThrows(UnrecoverableKeyException.class, () -> new KeystoreIdentity().get());
    }

    public static final class FailingProvider extends Provider {

        public FailingProvider() {
            super(STORE, 1, "a keystore that does not answer");
            put("KeyStore." + STORE, FailingStore.class.getName());
        }
    }

    /** Answers as the one of Android does when its service fails: no alias, no certificate, and an error for the key. */
    public static final class FailingStore extends KeyStoreSpi {

        @Override
        public Key engineGetKey(String alias, char[] password) throws UnrecoverableKeyException {
            throw new UnrecoverableKeyException("keystore busy");
        }

        @Override
        public boolean engineContainsAlias(String alias) {
            return false;
        }

        @Override
        public Certificate[] engineGetCertificateChain(String alias) {
            return null;
        }

        @Override
        public Certificate engineGetCertificate(String alias) {
            return null;
        }

        @Override
        public Date engineGetCreationDate(String alias) {
            return null;
        }

        @Override
        public void engineSetKeyEntry(String alias, Key key, char[] password, Certificate[] chain) {}

        @Override
        public void engineSetKeyEntry(String alias, byte[] key, Certificate[] chain) {}

        @Override
        public void engineSetCertificateEntry(String alias, Certificate certificate) {}

        @Override
        public void engineDeleteEntry(String alias) {}

        @Override
        public Enumeration<String> engineAliases() {
            return Collections.emptyEnumeration();
        }

        @Override
        public int engineSize() {
            return 0;
        }

        @Override
        public boolean engineIsKeyEntry(String alias) {
            return false;
        }

        @Override
        public boolean engineIsCertificateEntry(String alias) {
            return false;
        }

        @Override
        public String engineGetCertificateAlias(Certificate certificate) {
            return null;
        }

        @Override
        public void engineStore(OutputStream stream, char[] password) {}

        @Override
        public void engineLoad(InputStream stream, char[] password) {}
    }
}
