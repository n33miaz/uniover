package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.Key;
import java.security.Provider;
import java.security.Security;
import java.security.cert.Certificate;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** Each reading of the Android Keystore asks another process: a session that opens again needs none. */
@RunWith(RobolectricTestRunner.class)
public class KeystoreIdentityReadsTest {

    private static final String STORE = "AndroidKeyStore";
    private static final AtomicInteger READS = new AtomicInteger();
    private static TlsIdentity kept;

    @Before
    public void setUp() throws Exception {
        kept = FakeAndroidTv.newIdentity("phone");
        READS.set(0);
        Security.addProvider(new CountingProvider());
    }

    @After
    public void tearDown() {
        Security.removeProvider(STORE);
    }

    @Test
    public void theKeystoreIsReadOnceForAllTheSessions() throws Exception {
        KeystoreIdentity identity = new KeystoreIdentity();
        TlsIdentity first = identity.get();
        assertEquals(kept, first);
        int once = READS.get();
        assertTrue(once > 0);
        assertSame(first, identity.get());
        assertEquals(once, READS.get());
    }

    /** The service of the keystore may have started again, and then what was read from it no longer signs. */
    @Test
    public void aHandshakeThatFailsReadsItAgain() throws Exception {
        KeystoreIdentity identity = new KeystoreIdentity();
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            Socket plain = new Socket(server.getInetAddress(), server.getLocalPort());
            server.accept().close();
            TvError error = assertThrows(TvError.class, () -> PinnedTls.over(plain, identity, "pin", new TvLimits()));
            assertEquals(TvError.UNREACHABLE, error.code);
        }
        int before = READS.get();
        assertEquals(kept, identity.get());
        assertTrue(READS.get() > before);
    }

    public static final class CountingProvider extends Provider {

        public CountingProvider() {
            super(STORE, 1, "a keystore that counts its readings");
            put("KeyStore." + STORE, CountingStore.class.getName());
        }
    }

    public static final class CountingStore extends KeystoreIdentityTest.FailingStore {

        @Override
        public Key engineGetKey(String alias, char[] password) {
            READS.incrementAndGet();
            return kept.key();
        }

        @Override
        public Certificate engineGetCertificate(String alias) {
            READS.incrementAndGet();
            return kept.certificate();
        }
    }
}
