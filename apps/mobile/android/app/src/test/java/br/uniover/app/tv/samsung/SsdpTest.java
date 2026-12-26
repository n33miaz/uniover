package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** A TV on loopback whose answers are already there when the phone starts to listen, so no test depends on a thread. */
public class SsdpTest {

    private static final InetAddress HERE = InetAddress.getLoopbackAddress();
    private static final String OK = "HTTP/1.1 200 OK\r\n";

    private final SamsungOptions options = new SamsungOptions();
    private DatagramSocket tv;

    @Before
    public void setUp() throws Exception {
        tv = new DatagramSocket(0, HERE);
        options.ssdpPort = tv.getLocalPort();
        options.ssdpGroup = "127.0.0.1";
        options.ssdpListenMs = 500;
    }

    @After
    public void tearDown() {
        tv.close();
    }

    private List<String> locations(InetAddress of, String... answers) {
        NetworkAccess network = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return null;
            }

            @Override
            public void bind(Socket socket) {}

            @Override
            public void bind(DatagramSocket socket) throws IOException {
                for (String answer : answers) {
                    byte[] bytes = answer.getBytes(StandardCharsets.ISO_8859_1);
                    tv.send(new DatagramPacket(bytes, bytes.length, HERE, socket.getLocalPort()));
                }
            }
        };
        return Ssdp.locations(of, network, options);
    }

    private static String at(String place) {
        return OK + "LOCATION: " + place + "\r\n\r\n";
    }

    /** What each question that arrived looks for. */
    private List<String> questions() throws IOException {
        List<String> found = new ArrayList<>();
        tv.setSoTimeout(50);
        while (true) {
            DatagramPacket question = new DatagramPacket(new byte[2048], 2048);
            try {
                tv.receive(question);
            } catch (SocketTimeoutException e) {
                return found;
            }
            String text = new String(question.getData(), 0, question.getLength(), StandardCharsets.US_ASCII);
            assertTrue(text, text.startsWith("M-SEARCH * HTTP/1.1\r\n") && text.endsWith("\r\n\r\n"));
            found.add(text.replaceAll("(?s).*\r\nST:([^\r]+)\r.*", "$1"));
        }
    }

    @Test
    public void aTvThatAnswersIsAskedAloneAndTheGroupIsNot() throws Exception {
        assertEquals(List.of("http://127.0.0.1:1/a"), locations(HERE, at("http://127.0.0.1:1/a")));
        assertEquals(List.of("upnp:rootdevice", "urn:schemas-upnp-org:device:MediaRenderer:1"), questions());
    }

    @Test
    public void anAnswerWithoutALocationIsSkippedAndTheNextOneCounts() {
        assertEquals(
            List.of("http://127.0.0.1:1/a"),
            locations(
                HERE,
                "",
                "LOCATION: http://127.0.0.1:1/b",
                "NOTIFY * HTTP/1.1\r\nLOCATION: http://127.0.0.1:1/b\r\n\r\n",
                OK,
                OK + "LOCAT",
                OK + "ST: upnp:rootdevice\r\n\r\n",
                at(""),
                at("http://127.0.0.1:1/a")
            )
        );
    }

    @Test
    public void withoutALocationTheGroupIsAskedToo() throws Exception {
        assertEquals(List.of(), locations(HERE, OK));
        assertEquals(4, questions().size());
    }

    @Test
    public void keepsEachLocationOnceUpToTheLimit() {
        options.ssdpAnswers = 2;
        assertEquals(List.of("a", "b"), locations(HERE, at("a"), at("a"), at("b"), at("c")));
    }

    @Test
    public void theAnswerOfAnotherDeviceDoesNotCount() throws Exception {
        assertEquals(List.of(), locations(InetAddress.getByName("127.0.0.2"), at("http://127.0.0.1:1/a")));
    }
}
