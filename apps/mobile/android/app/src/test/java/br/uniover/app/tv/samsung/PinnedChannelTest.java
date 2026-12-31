package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import org.junit.After;
import org.junit.Before;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PinnedChannelTest {

    private static final String CHANNEL = "samsung.remote.control";
    private static final long WAIT_S = 30;

    @ClassRule
    public static final TemporaryFolder keys = new TemporaryFolder();

    private static SSLContext context;
    private static String fingerprint;

    private final TvLimits limits = new TvLimits();
    private final SamsungOptions options = new SamsungOptions();
    private final Dialer dialer = new Dialer(new Loopback(), address -> true);
    private SSLServerSocket tv;

    /** What the TV does after it read the request of the phone. */
    private interface Reply {
        void to(List<String> request, InputStream in, OutputStream out) throws Exception;
    }

    private static final class Loopback implements NetworkAccess {

        @Override
        public LocalNetwork current() {
            return null;
        }

        @Override
        public void bind(Socket socket) {}

        @Override
        public void bind(DatagramSocket socket) {}
    }

    @BeforeClass
    public static void certificate() throws Exception {
        File file = FakeSamsungTv.keys(new File(keys.getRoot(), "tv"));
        KeyStore store = KeyStore.getInstance("JKS");
        try (InputStream in = new FileInputStream(file)) {
            store.load(in, FakeSamsungTv.PASSWORD);
        }
        KeyManagerFactory factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        factory.init(store, FakeSamsungTv.PASSWORD);
        context = SSLContext.getInstance("TLS");
        context.init(factory.getKeyManagers(), null, null);
        StringBuilder hex = new StringBuilder();
        byte[] encoded = ((X509Certificate) store.getCertificate("tv")).getEncoded();
        for (byte part : MessageDigest.getInstance("SHA-256").digest(encoded)) {
            hex.append(String.format("%02x", part));
        }
        fingerprint = hex.toString();
    }

    @Before
    public void listen() throws IOException {
        tv = (SSLServerSocket) context
            .getServerSocketFactory()
            .createServerSocket(0, 10, InetAddress.getLoopbackAddress());
        options.remotePort = tv.getLocalPort();
    }

    @After
    public void close() throws IOException {
        tv.close();
    }

    /** Serves one connection; the result is the request of the phone, once the reply ended. */
    private CompletableFuture<List<String>> answer(Reply reply) {
        CompletableFuture<List<String>> served = new CompletableFuture<>();
        Thread thread = new Thread(() -> {
            try (SSLSocket session = (SSLSocket) tv.accept()) {
                session.setSoTimeout((int) TimeUnit.SECONDS.toMillis(WAIT_S));
                BufferedReader in = new BufferedReader(
                    new InputStreamReader(session.getInputStream(), StandardCharsets.US_ASCII)
                );
                List<String> request = new ArrayList<>();
                for (String line = in.readLine(); line != null && !line.isEmpty(); line = in.readLine()) {
                    request.add(line);
                }
                reply.to(request, session.getInputStream(), session.getOutputStream());
                served.complete(request);
            } catch (Exception e) {
                served.completeExceptionally(e);
            }
        });
        thread.setDaemon(true);
        thread.start();
        return served;
    }

    private static void upgrade(List<String> request, InputStream in, OutputStream out) throws Exception {
        String key = header(request, "Sec-WebSocket-Key");
        byte[] proof = MessageDigest.getInstance("SHA-1").digest(
            (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)
        );
        write(
            out,
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
            Base64.getEncoder().encodeToString(proof) +
            "\r\n\r\n"
        );
    }

    private static void write(OutputStream out, String text) throws IOException {
        out.write(text.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private static String header(List<String> request, String name) {
        String start = name + ": ";
        return request.stream().filter(line -> line.startsWith(start)).findFirst().orElseThrow().substring(start.length());
    }

    private PinnedChannel open(String channel, String pin, String token) throws TvError {
        return PinnedChannel.open(dialer, InetAddress.getLoopbackAddress(), channel, pin, token, limits, options, TimeLeft.NO_LIMIT);
    }

    private static String target(String channel) {
        String name = Base64.getEncoder().encodeToString("UniOver Phone".getBytes(StandardCharsets.UTF_8));
        return "/api/v2/channels/" + channel + "?name=" + name;
    }

    @Test
    public void pairingAsksForTheChannelByNameAndGivesTheCertificateShown() throws Exception {
        CompletableFuture<List<String>> served = answer(PinnedChannelTest::upgrade);

        PinnedChannel channel = open(CHANNEL, null, null);
        try (Socket plain = channel.plain()) {
            List<String> request = served.get(WAIT_S, TimeUnit.SECONDS);
            assertEquals("GET " + target(CHANNEL) + " HTTP/1.1", request.get(0));
            assertEquals(
                InetAddress.getLoopbackAddress().getHostAddress() + ":" + options.remotePort,
                header(request, "Host")
            );
            assertEquals(fingerprint, channel.certificate());
            assertNotNull(channel.socket());
        }
    }

    @Test
    public void thePairedTvGetsTheTokenEscapedInTheQuery() throws Exception {
        CompletableFuture<List<String>> served = answer(PinnedChannelTest::upgrade);

        PinnedChannel channel = open("another.channel", fingerprint, "a b&name=c#d");
        try (Socket plain = channel.plain()) {
            assertEquals(
                "GET " + target("another.channel") + "&token=a+b%26name%3Dc%23d HTTP/1.1",
                served.get(WAIT_S, TimeUnit.SECONDS).get(0)
            );
        }
    }

    @Test
    public void aReadOfTheOpenChannelWaitsHalfTheSilenceLimit() throws Exception {
        limits.silenceMs = 9_000;
        answer(PinnedChannelTest::upgrade);

        PinnedChannel channel = open(CHANNEL, null, null);
        try (Socket plain = channel.plain()) {
            // The TLS socket has no timeout of its own: it sets the one of the connection under it.
            assertEquals(4_500, plain.getSoTimeout());
        }
    }

    @Test
    public void anotherCertificateIsRefusedBeforeAnythingIsAsked() throws Exception {
        CompletableFuture<List<String>> served = answer((request, in, out) -> {});

        TvError error = assertThrows(TvError.class, () -> open(CHANNEL, "0".repeat(64), "10203040"));

        assertEquals(TvError.NOT_PAIRED, error.code);
        // The handshake failed on the side of the TV too, so no request with the token ever reached it.
        assertThrows(Exception.class, () -> served.get(WAIT_S, TimeUnit.SECONDS));
    }

    @Test
    public void anAnswerThatDoesNotOpenTheChannelEndsTheConnection() throws Exception {
        CompletableFuture<List<String>> served = answer((request, in, out) -> {
            write(out, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
            assertEquals("the phone closed", -1, in.read());
        });

        TvError error = assertThrows(TvError.class, () -> open(CHANNEL, null, null));

        assertEquals(TvError.UNREACHABLE, error.code);
        served.get(WAIT_S, TimeUnit.SECONDS);
    }

    @Test
    public void anAnswerThatOnlyTricklesDoesNotOutlastTheExchangeLimit() throws Exception {
        limits.exchangeMs = 3_000;
        CompletableFuture<List<String>> served = answer((request, in, out) -> {
            write(out, "HTTP/1.1 101 Switching Protocols\r\nX-Slow: ");
            // Every byte comes well inside any read timeout: only a limit on the whole exchange ends this.
            assertThrows(IOException.class, () -> {
                for (int sent = 0; sent < 150; sent++) {
                    Thread.sleep(100);
                    write(out, "a");
                }
            });
        });

        TvError error = assertThrows(TvError.class, () -> open(CHANNEL, null, null));

        assertEquals(TvError.UNREACHABLE, error.code);
        served.get(WAIT_S, TimeUnit.SECONDS);
    }

    @Test
    public void aTvWithNothingOnThePortIsUnreachable() throws Exception {
        tv.close();

        TvError error = assertThrows(TvError.class, () -> open(CHANNEL, null, null));

        assertEquals(TvError.UNREACHABLE, error.code);
    }
}
