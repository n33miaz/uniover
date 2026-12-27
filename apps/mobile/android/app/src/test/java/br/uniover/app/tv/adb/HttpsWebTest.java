package br.uniover.app.tv.adb;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.MalformedURLException;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;
import org.junit.After;
import org.junit.Before;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class HttpsWebTest {

    private static final char[] PASSWORD = "local-test-only".toCharArray();

    @ClassRule
    public static final TemporaryFolder FOLDER = new TemporaryFolder(new File("build"));

    private static SSLContext tls;

    private final HttpsWeb web = new HttpsWeb();
    private SSLSocketFactory previous;
    private Server server;

    /** A certificate for the loopback address, made for this run and trusted only by it. */
    @BeforeClass
    public static void makeCertificate() throws Exception {
        File store = new File(FOLDER.getRoot(), "server.p12");
        Process keytool = new ProcessBuilder(
            new File(System.getProperty("java.home"), "bin/keytool").getPath(),
            "-genkeypair", "-alias", "server", "-keyalg", "EC", "-dname", "CN=localhost",
            "-ext", "SAN=ip:127.0.0.1", "-validity", "2", "-storetype", "PKCS12",
            "-keystore", store.getAbsolutePath(), "-storepass", new String(PASSWORD)
        ).inheritIO().start();
        assertTrue(keytool.waitFor(60, TimeUnit.SECONDS));
        assertEquals(0, keytool.exitValue());

        KeyStore keys = KeyStore.getInstance("PKCS12");
        try (InputStream in = new FileInputStream(store)) {
            keys.load(in, PASSWORD);
        }
        KeyStore trusted = KeyStore.getInstance("PKCS12");
        trusted.load(null, null);
        trusted.setCertificateEntry("server", keys.getCertificate("server"));
        KeyManagerFactory own = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        own.init(keys, PASSWORD);
        TrustManagerFactory trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trust.init(trusted);
        tls = SSLContext.getInstance("TLS");
        tls.init(own.getKeyManagers(), trust.getTrustManagers(), null);
    }

    @Before
    public void start() throws IOException {
        previous = HttpsURLConnection.getDefaultSSLSocketFactory();
        HttpsURLConnection.setDefaultSSLSocketFactory(tls.getSocketFactory());
        server = new Server(tls.getServerSocketFactory().createServerSocket(0, 10, loopback()), "https");
    }

    @After
    public void stop() throws IOException {
        HttpsURLConnection.setDefaultSSLSocketFactory(previous);
        server.close();
    }

    @Test
    public void openReadsTheBodyOfAFoundFile() throws IOException {
        server.answer("/file", "200 OK", "content");

        try (InputStream in = web.open(server.address("/file"))) {
            assertArrayEquals("content".getBytes(StandardCharsets.UTF_8), readAll(in));
        }

        assertEquals(List.of("GET /file HTTP/1.1"), server.requests);
    }

    @Test
    public void openAcceptsAnEmptyFile() throws IOException {
        server.answer("/file", "200 OK", "");

        try (InputStream in = web.open(server.address("/file"))) {
            assertEquals(-1, in.read());
        }
    }

    @Test
    public void openRefusesEveryStatusButOk() {
        for (String status : new String[] { "201 Created", "204 No Content", "206 Partial Content", "404 Not Found",
            "500 Internal Server Error" }) {
            server.answer("/file", status, "");

            IOException error = assertThrows(status, IOException.class, () -> web.open(server.address("/file")));

            assertEquals(status, "not found", error.getMessage());
        }
    }

    @Test
    public void openFollowsARedirectThatStaysOnHttps() throws IOException {
        server.redirect("/latest", server.address("/file"));
        server.answer("/file", "200 OK", "content");

        try (InputStream in = web.open(server.address("/latest"))) {
            assertArrayEquals("content".getBytes(StandardCharsets.UTF_8), readAll(in));
        }
    }

    @Test
    public void openDoesNotFollowARedirectToPlainHttp() throws IOException {
        try (Server plain = new Server(new ServerSocket(0, 10, loopback()), "http")) {
            plain.answer("/file", "200 OK", "content");
            server.redirect("/latest", plain.address("/file"));

            assertThrows(IOException.class, () -> web.open(server.address("/latest")));

            assertEquals(List.of(), plain.requests);
        }
    }

    @Test
    public void locationAsksForTheHeadersAndDoesNotGoThere() throws IOException {
        String target = server.address("/releases/download/v1.2.3/file");
        server.redirect("/latest", target);

        assertEquals(target, web.location(server.address("/latest")));

        assertEquals(List.of("HEAD /latest HTTP/1.1"), server.requests);
    }

    @Test
    public void locationIsNullWhenTheAddressLeadsNowhere() throws IOException {
        server.answer("/file", "200 OK", "content");
        server.answer("/missing", "404 Not Found", "");

        assertNull(web.location(server.address("/file")));
        assertNull(web.location(server.address("/missing")));
    }

    @Test
    public void locationGivesUpOnASilentServer() throws IOException {
        server.silent("/latest");
        long start = System.nanoTime();

        assertNull(web.location(server.address("/latest")));

        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
        // Well under the 15 s that a download may wait.
        assertTrue("waited " + waited, waited >= 2_500 && waited < 12_000);
    }

    @Test
    public void refusesAnAddressThatIsNotAUrl() {
        for (String address : new String[] { "", "latest/download", "nowhere://example.org/file" }) {
            assertThrows(address, MalformedURLException.class, () -> web.open(address));
            assertThrows(address, MalformedURLException.class, () -> web.location(address));
        }
    }

    @Test
    public void sendsNothingToAPlainHttpAddress() throws IOException {
        try (Server plain = new Server(new ServerSocket(0, 10, loopback()), "http")) {
            assertThrows(Exception.class, () -> web.open(plain.address("/file")));
            assertThrows(Exception.class, () -> web.location(plain.address("/file")));

            assertEquals(List.of(), plain.requests);
        }
    }

    private static InetAddress loopback() throws IOException {
        return InetAddress.getByName("127.0.0.1");
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream content = new ByteArrayOutputStream();
        byte[] part = new byte[256];
        for (int count = in.read(part); count >= 0; count = in.read(part)) {
            content.write(part, 0, count);
        }
        return content.toByteArray();
    }

    /** One request for each connection, answered by its path. */
    private static final class Server implements AutoCloseable {

        final List<String> requests = new CopyOnWriteArrayList<>();
        private final Map<String, String> answers = new HashMap<>();
        private final List<Socket> open = new ArrayList<>();
        private final ServerSocket socket;
        private final String scheme;

        Server(ServerSocket socket, String scheme) {
            this.socket = socket;
            this.scheme = scheme;
            Thread thread = new Thread(this::serve);
            thread.setDaemon(true);
            thread.start();
        }

        String address(String path) {
            return scheme + "://127.0.0.1:" + socket.getLocalPort() + path;
        }

        synchronized void answer(String path, String status, String body) {
            answers.put(path, "HTTP/1.1 " + status + "\r\nContent-Length: " + body.length()
                + "\r\nConnection: close\r\n\r\n" + body);
        }

        synchronized void redirect(String path, String target) {
            answers.put(path, "HTTP/1.1 302 Found\r\nLocation: " + target
                + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }

        /** Takes the request and never answers. */
        synchronized void silent(String path) {
            answers.put(path, null);
        }

        private void serve() {
            while (!socket.isClosed()) {
                try {
                    Socket client = socket.accept();
                    synchronized (this) {
                        open.add(client);
                    }
                    client.setSoTimeout(10_000);
                    reply(client);
                } catch (IOException e) {
                    // The test sees the failure on its side of the connection.
                }
            }
        }

        private void reply(Socket client) throws IOException {
            String request = readLine(client.getInputStream());
            if (request.isEmpty()) {
                return;
            }
            while (!readLine(client.getInputStream()).isEmpty()) {
                // The headers do not change the answer.
            }
            requests.add(request);
            String answer;
            synchronized (this) {
                answer = answers.get(request.split(" ")[1]);
            }
            if (answer != null) {
                // A HEAD answer has the headers only.
                if (request.startsWith("HEAD ")) {
                    answer = answer.substring(0, answer.indexOf("\r\n\r\n") + 4);
                }
                client.getOutputStream().write(answer.getBytes(StandardCharsets.US_ASCII));
                client.close();
            }
        }

        private static String readLine(InputStream in) throws IOException {
            StringBuilder line = new StringBuilder();
            for (int next = in.read(); next >= 0 && next != '\n'; next = in.read()) {
                if (next != '\r') {
                    line.append((char) next);
                }
            }
            return line.toString();
        }

        @Override
        public synchronized void close() throws IOException {
            socket.close();
            for (Socket client : open) {
                client.close();
            }
        }
    }
}
