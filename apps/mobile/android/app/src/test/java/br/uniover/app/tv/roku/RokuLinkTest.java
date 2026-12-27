package br.uniover.app.tv.roku;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvState;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** When a session with a Roku on loopback ends, and what one request of it takes as an answer. */
public class RokuLinkTest {

    private static final int TOTAL_MS = 1_000;
    private static final String APP = RokuLink.APP_PREFIX + "12";

    private static final class Listener implements TvLink.Listener {

        final List<TvState> states = new ArrayList<>();
        /** The code of each end, {@code null} when nothing explains it. */
        final List<String> closed = new ArrayList<>();

        @Override
        public void onState(TvState state) {
            states.add(state);
        }

        @Override
        public void onClosed(TvError why) {
            closed.add(why == null ? null : why.code);
        }
    }

    private final Listener listener = new Listener();
    /** Holds the answers that must not come before the test ends. */
    private final CountDownLatch over = new CountDownLatch(1);
    private FakeRoku roku;
    private RokuHttp http;
    private RokuLink link;
    private int refused;

    @Before
    public void setUp() throws Exception {
        roku = new FakeRoku();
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
        Dialer dialer = new Dialer(network, InetAddress::isLoopbackAddress);
        RokuOptions options = new RokuOptions(roku.port(), TOTAL_MS, TOTAL_MS, 16 * 1024);
        http = new RokuHttp(dialer, InetAddress.getLoopbackAddress(), options);
        PairedTv tv = new PairedTv("tv-1", "roku", "Sala de Teste", "127.0.0.1", null, Map.of());
        RokuText text = new RokuText(60_000, () -> 0);
        link = new RokuLink(http, tv, RokuInfo.read(http), options, 64, text, () -> refused++, listener, null);
        roku.requests.clear();
    }

    @After
    public void tearDown() throws Exception {
        over.countDown();
        roku.close();
    }

    private static String code(org.junit.function.ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    private void silent(String path) {
        roku.replies.put(path, out -> {
            try {
                over.await(30, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
    }

    private void raw(String path, String answer) {
        roku.replies.put(path, out -> out.write(answer.getBytes(StandardCharsets.US_ASCII)));
    }

    private void assertEnded(String why) {
        assertFalse(link.isOpen());
        assertEquals(java.util.Collections.singletonList(why), listener.closed);
    }

    // --- close --------------------------------------------------------------------------------------

    @Test
    public void aClosedLinkSendsNothingAndTellsNoEnd() {
        link.close();
        link.close();
        assertFalse(link.isOpen());
        assertEquals(TvError.UNREACHABLE, code(() -> link.key("UP", TvLink.Direction.SHORT)));
        assertEquals(TvError.UNREACHABLE, code(() -> link.text("a")));
        assertEquals(TvError.UNREACHABLE, code(() -> link.launchApp(APP)));
        assertEquals(TvError.UNREACHABLE, code(link::apps));
        assertTrue(roku.requests.isEmpty());
        assertTrue(listener.closed.isEmpty());
        assertEquals(0, refused);
    }

    // --- what the list of apps does to the session --------------------------------------------------

    @Test
    public void aForbiddenAppListEndsTheSessionAndExplains() {
        roku.status("/query/apps", "403 Forbidden");
        assertEquals(TvError.NOT_PAIRED, code(link::apps));
        assertEnded(TvError.NOT_PAIRED);
        assertEquals(1, refused);
    }

    @Test
    public void anUnansweredAppListEndsTheSessionAsUnreachable() {
        raw("/query/apps", "");
        assertEquals(TvError.UNREACHABLE, code(link::apps));
        assertEnded(null);
        assertEquals(0, refused);
    }

    @Test
    public void aRefusedAppListKeepsTheSession() {
        roku.status("/query/apps", "500 Error");
        assertEquals(TvError.FAILED, code(link::apps));
        assertTrue(link.isOpen());
        assertTrue(listener.closed.isEmpty());
    }

    // --- commands -----------------------------------------------------------------------------------

    @Test
    public void aRefusedLaunchKeepsTheSessionAndTheAppInFront() {
        roku.status("/launch/12", "503 Busy");
        assertEquals(TvError.FAILED, code(() -> link.launchApp(APP)));
        assertTrue(link.isOpen());
        assertEquals(List.of(new TvState("unknown", null, null)), listener.states);
    }

    @Test
    public void aTextRefusedAtTheFirstCharacterKeepsItsReason() {
        roku.status("/keypress/Lit_a", "503 Busy");
        assertEquals(TvError.FAILED, code(() -> link.text("ab")));
        assertEquals(List.of("/keypress/Lit_a"), roku.posts);
        assertTrue(link.isOpen());
    }

    @Test(timeout = 20_000)
    public void aCommandNeverAnsweredIsUncertainAfterTheTimeInAll() {
        silent("/keypress/Up");
        assertEquals(TvError.UNCERTAIN, code(() -> link.key("UP", TvLink.Direction.SHORT)));
        assertEnded(null);
        assertEquals(List.of("/keypress/Up"), roku.posts);
    }

    // --- one request --------------------------------------------------------------------------------

    @Test
    public void anAnswerOtherThanOkComesWithoutItsBody() throws Exception {
        raw("/query/apps", "HTTP/1.1 500 Error\r\nContent-Length: 4\r\n\r\nbody");
        RokuHttp.Answer answer = http.get("/query/apps");
        assertEquals(500, answer.status());
        assertArrayEquals(new byte[0], answer.body());
    }

    @Test
    public void aCommandDoesNotWaitForTheBodyOfItsAnswer() throws Exception {
        raw("/keypress/Up", "HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\n");
        assertEquals(RokuHttp.OK, http.post("/keypress/Up"));
    }

    @Test
    public void aBodyWithoutALengthEndsWithTheConnection() throws Exception {
        raw("/query/apps", "HTTP/1.0 200 OK\r\n\r\n<apps/>");
        assertArrayEquals("<apps/>".getBytes(StandardCharsets.US_ASCII), http.get("/query/apps").body());
    }

    @Test(timeout = 20_000)
    public void nothingListeningIsUnreachableForAQuestionAndForACommand() throws Exception {
        roku.close();
        assertEquals(TvError.UNREACHABLE, code(() -> http.get("/query/apps")));
        assertEquals(TvError.UNREACHABLE, code(() -> http.post("/keypress/Up")));
        assertNull(RokuLink.activeApp(http, 64));
    }
}
