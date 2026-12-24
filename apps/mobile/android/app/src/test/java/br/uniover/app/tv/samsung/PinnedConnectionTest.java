package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.security.KeyStore;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PinnedConnectionTest {

    private static final long HANDSHAKE_MS = 10_000;

    @ClassRule
    public static final TemporaryFolder keys = new TemporaryFolder();

    private static SSLServerSocket tv;
    private static CompletableFuture<Void> answering;

    @BeforeClass
    public static void listen() throws Exception {
        File file = FakeSamsungTv.keys(new File(keys.getRoot(), "tv"));
        KeyStore store = KeyStore.getInstance("JKS");
        try (InputStream in = new FileInputStream(file)) {
            store.load(in, FakeSamsungTv.PASSWORD);
        }
        KeyManagerFactory factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        factory.init(store, FakeSamsungTv.PASSWORD);
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(factory.getKeyManagers(), null, null);
        tv = (SSLServerSocket) context
            .getServerSocketFactory()
            .createServerSocket(0, 10, InetAddress.getLoopbackAddress());
        answering = CompletableFuture.runAsync(() -> {
            while (!tv.isClosed()) {
                try (SSLSocket session = (SSLSocket) tv.accept()) {
                    session.startHandshake();
                } catch (Exception e) {
                    // The phone refused the certificate, or the test ended.
                }
            }
        });
    }

    @AfterClass
    public static void close() throws Exception {
        tv.close();
        answering.get();
    }

    private static PinnedConnection connect(String pin) throws Exception {
        Socket plain = new Socket(InetAddress.getLoopbackAddress(), tv.getLocalPort());
        return PinnedConnection.over(plain, pin, HANDSHAKE_MS);
    }

    @Test
    public void thePinnedCertificateOpensARestrictedSession() throws Exception {
        PinnedConnection first = connect(null);
        first.socket().close();

        PinnedConnection pinned = connect(first.certificate());
        try (SSLSocket socket = pinned.socket()) {
            assertEquals(Set.of("TLSv1.2", "TLSv1.3"), Set.of(socket.getEnabledProtocols()));
            assertEquals(first.certificate(), pinned.certificate());
        }
    }

    @Test
    public void anotherCertificateIsNotThePairedTv() {
        TvError error = assertThrows(TvError.class, () -> connect("0".repeat(64)));

        assertEquals(TvError.NOT_PAIRED, error.code);
    }
}
