package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvError;
import java.io.OutputStream;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** One answer of a server on loopback, byte by byte. */
public class HttpTest {

    private static final int MAX = 64;

    private ServerSocket server;

    @Before
    public void setUp() throws Exception {
        server = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());
    }

    @After
    public void tearDown() throws Exception {
        server.close();
    }

    private Http.Response ask(String answer, long gapMs, int timeoutMs) throws Exception {
        Thread thread = new Thread(() -> {
            try (Socket socket = server.accept()) {
                byte[] question = new byte[4096];
                socket.getInputStream().read(question);
                OutputStream out = socket.getOutputStream();
                for (byte one : answer.getBytes(StandardCharsets.UTF_8)) {
                    out.write(one);
                    out.flush();
                    Thread.sleep(gapMs);
                }
            } catch (Exception e) {
                // The client closed first.
            }
        });
        thread.setDaemon(true);
        thread.start();
        NetworkAccess network = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return null;
            }

            @Override
            public void bind(Socket socket) {}

            @Override
            public void bind(DatagramSocket socket) {}
        };
        Http http = new Http(new Dialer(network, InetAddress::isLoopbackAddress), timeoutMs, MAX);
        return http.send(InetAddress.getLoopbackAddress(), server.getLocalPort(), "GET", "/", Map.of(), "");
    }

    private Http.Response ask(String answer) throws Exception {
        return ask(answer, 0, 5_000);
    }

    @Test
    public void readsABodyByItsLengthByPartsOrUntilTheEnd() throws Exception {
        assertEquals("hello", ask("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello, more").body());
        assertEquals(
            "hello world",
            ask(
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6;x=y\r\n world\r\n0\r\n\r\n"
            ).body()
        );
        assertEquals("hello", ask("HTTP/1.0 200 OK\r\n\r\nhello").body());
    }

    @Test
    public void givesNoBodyThatIsTooLargeCutOrInvalid() throws Exception {
        assertNull(ask("HTTP/1.1 200 OK\r\nContent-Length: 65\r\n\r\n").body());
        assertNull(ask("HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n").body());
        assertNull(ask("HTTP/1.1 200 OK\r\n\r\n" + "x".repeat(65)).body());
        assertNull(ask("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n41\r\n").body());
        assertNull(ask("HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nhello").body());
        assertNull(ask("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 5\r\n\r\nhello").body());
    }

    @Test
    public void followsNoRedirect() throws Exception {
        assertEquals(
            302,
            ask("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1/\r\nContent-Length: 0\r\n\r\n").status()
        );
    }

    @Test
    public void anAnswerThatIsNotHttpOrTakesTooLongIsUncertain() {
        assertEquals(TvError.UNCERTAIN, assertThrows(TvError.class, () -> ask("hello\r\n\r\n")).code);
        long start = System.nanoTime();
        assertEquals(
            TvError.UNCERTAIN,
            assertThrows(TvError.class, () -> ask("HTTP/1.1 " + "x".repeat(400), 20, 300)).code
        );
        // Whole, the answer takes 8 seconds.
        assertTrue(System.nanoTime() - start < 5_000_000_000L);
    }

    @Test
    public void nobodyThereIsUnreachable() throws Exception {
        server.close();
        assertEquals(TvError.UNREACHABLE, assertThrows(TvError.class, () -> ask("")).code);
    }
}
