package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvLink.Direction;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvState;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.LockSupport;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;

/** Every connection goes to a fake Roku on loopback, which only the rule injected here accepts. */
public class RokuFamilyTest {

    private static final int MAX_BYTES = 16 * 1024;
    private static final String PLAYER = "<is-tv>false</is-tv>";

    private final TvLimits limits = new TvLimits();
    private final AtomicInteger helps = new AtomicInteger();
    private final Listener listener = new Listener();
    private FakeRoku roku;
    private RokuFamily family;

    private static final class Listener implements TvLink.Listener {

        final List<TvState> states = new CopyOnWriteArrayList<>();
        final List<String> closed = new CopyOnWriteArrayList<>();

        @Override
        public void onState(TvState state) {
            states.add(state);
        }

        @Override
        public void onClosed(TvError why) {
            closed.add(why == null ? "closed" : why.code);
        }
    }

    @Before
    public void setUp() throws Exception {
        roku = new FakeRoku();
        family = family(roku.port(), 5_000);
    }

    @After
    public void tearDown() throws Exception {
        roku.close();
    }

    private RokuFamily family(int port, int totalMs) {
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
        return new RokuFamily(
            new Dialer(network, InetAddress::isLoopbackAddress),
            limits,
            new RokuOptions(port, 2_000, totalMs, MAX_BYTES),
            helps::incrementAndGet
        );
    }

    private static String code(ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    private PairedTv pair() throws Exception {
        try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
            assertEquals(TvPairing.Method.NONE, pairing.method());
            PairedTv tv = pairing.finish(null);
            return new PairedTv("tv", tv.family(), tv.name(), tv.address(), tv.mac(), tv.data());
        }
    }

    private TvLink open() throws Exception {
        return family.open(pair(), listener);
    }

    @Test
    public void theSerialSaysWhichOneItIs() throws Exception {
        assertEquals(FakeRoku.SERIAL, family.identity(pair()));
        assertEquals(null, family.identity(new PairedTv("tv", "roku", null, "127.0.0.1", null, Map.of())));
    }

    @Test
    public void anotherRokuDoesNotTakeThePlaceOfTheRenewedOne() throws Exception {
        InetAddress here = InetAddress.getLoopbackAddress();
        PairedTv old = pair();
        family.pair(here, old).close();
        family.pair(here, old.without(PairedTv.CERTIFICATE)).close();
        roku.info("X0000000000", "");
        assertEquals(TvError.ANOTHER_TV, code(() -> family.pair(here, old)));
    }

    // --- keeping the device ---------------------------------------------------------------------

    @Test
    public void offersKeysTextAppsAndTurningOn() {
        assertEquals(
            Set.of(Feature.KEY, Feature.TEXT, Feature.LAUNCH, Feature.APPS, Feature.INPUTS, Feature.WAKE),
            family.features()
        );
    }

    @Test
    public void keepsTheDeviceByItsSerialWithoutAskingAnything() throws Exception {
        PairedTv tv = pair();
        assertEquals("roku", tv.family());
        assertEquals("Sala de Teste", tv.name());
        // The entry that makes two pairings of one TV the same TV.
        assertEquals(FakeRoku.SERIAL, tv.data().get(PairedTv.CERTIFICATE));
        assertTrue(roku.posts.isEmpty());
        assertEquals(0, helps.get());
    }

    @Test
    public void aDeviceWithoutASerialIsNotKept() {
        roku.xml("/query/device-info", "<device-info><is-tv>true</is-tv></device-info>");
        assertEquals(TvError.FAILED, code(this::pair));
    }

    @Test
    public void anotherSerialAtTheAddressIsNotUsed() throws Exception {
        PairedTv tv = pair();
        roku.info("X000000TEST2", "");
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv, listener)));
        roku.info("X000000TEST2", "<ecp-setting-mode>disabled</ecp-setting-mode>");
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv, listener)));
        assertTrue(roku.posts.isEmpty());
        assertEquals(0, helps.get());
    }

    @Test
    public void aTvKeptWithoutItsSerialIsPairedAgain() {
        PairedTv unknown = new PairedTv("x", "roku", "TV", "127.0.0.1", null, Map.of());
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(unknown, listener)));
        assertTrue(roku.requests.isEmpty());
    }

    @Test
    public void whatTheRuleDoesNotAllowIsUnreachable() {
        PairedTv outside = new PairedTv("x", "roku", "TV", "192.168.40.50", null, Map.of(PairedTv.CERTIFICATE, FakeRoku.SERIAL));
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(outside, listener)));
    }

    @Test
    public void tellsTheAppInFront() throws Exception {
        try (TvLink link = open()) {
            assertEquals(List.of(new TvState("unknown", "roku.app.id837", null)), listener.states);
            assertTrue(link.isOpen());
        }
        assertFalse(listener.closed.contains("closed"));
    }

    /** The answer about the device waits for the other question: one after the other, it would never come in time. */
    @Test
    public void asksWhichOneItIsAndTheAppInFrontTogether() throws Exception {
        PairedTv tv = pair();
        CountDownLatch askedTheApp = new CountDownLatch(1);
        AtomicBoolean together = new AtomicBoolean();
        FakeRoku.Reply device = roku.replies.get("/query/device-info");
        FakeRoku.Reply app = roku.replies.get("/query/active-app");
        roku.replies.put("/query/active-app", out -> {
            askedTheApp.countDown();
            app.write(out);
        });
        roku.replies.put("/query/device-info", out -> {
            try {
                together.set(askedTheApp.await(2, TimeUnit.SECONDS));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            device.write(out);
        });
        roku.requests.clear();
        try (TvLink link = family.open(tv, listener)) {
            link.key("OK", Direction.SHORT);
        }
        assertTrue(together.get());
        assertEquals("nothing is asked twice", 3, roku.requests.size());
        assertEquals("roku.app.id837", listener.states.get(0).app());
    }

    @Test
    public void whatAnotherDeviceHasInFrontIsNotTold() throws Exception {
        PairedTv tv = pair();
        roku.info("X000000TEST2", "");
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv, listener)));
        assertTrue(listener.states.isEmpty());
    }

    @Test
    public void worksWithoutTheAppInFront() throws Exception {
        roku.status("/query/active-app", "500 Error");
        try (TvLink link = open()) {
            link.key("OK", Direction.SHORT);
        }
        assertEquals(List.of("/keypress/Select"), roku.posts);
    }

    // --- control by mobile apps ---------------------------------------------------------------------

    @Test
    public void limitedAndDisabledModesShowWhereToEnableTheControl() throws Exception {
        PairedTv tv = pair();
        int shown = 0;
        for (String mode : List.of("limited", "Disabled")) {
            roku.info(FakeRoku.SERIAL, "<ecp-setting-mode>" + mode + "</ecp-setting-mode>");
            assertEquals(mode, TvError.NOT_PAIRED, code(this::pair));
            assertEquals(mode, ++shown, helps.get());
        }
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv, listener)));
        assertEquals(++shown, helps.get());
        assertTrue(roku.posts.isEmpty());
    }

    @Test
    public void aForbiddenAnswerIsTheLimitedMode() {
        roku.status("/query/device-info", "403 Forbidden");
        assertEquals(TvError.NOT_PAIRED, code(this::pair));
        assertEquals(1, helps.get());
    }

    @Test
    public void openingAgainExplainsOnceUntilTheControlWorks() throws Exception {
        PairedTv tv = pair();
        roku.status("/query/device-info", "403 Forbidden");
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv, listener)));
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv, listener)));
        assertEquals(1, helps.get());
        roku.info(FakeRoku.SERIAL, "");
        family.open(tv, listener).close();
        roku.status("/query/device-info", "403 Forbidden");
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv, listener)));
        assertEquals(2, helps.get());
    }

    @Test
    public void aForbiddenCommandEndsTheSessionAndExplains() throws Exception {
        TvLink link = open();
        roku.status("/keypress/Home", "403 Forbidden");
        assertEquals(TvError.NOT_PAIRED, code(() -> link.key("HOME", Direction.SHORT)));
        assertFalse(link.isOpen());
        assertEquals(List.of(TvError.NOT_PAIRED), listener.closed);
        assertEquals(1, helps.get());
    }

    // --- keys ---------------------------------------------------------------------------------------

    @Test
    public void sendsEachKeyByItsNameOnTheRoku() throws Exception {
        try (TvLink link = open()) {
            for (String key : List.of("UP", "OK", "BACK", "HOME", "MENU", "PLAY_PAUSE", "MEDIA_PREVIOUS", "CHANNEL_UP")) {
                link.key(key, Direction.SHORT);
            }
            link.key("LEFT", Direction.START_LONG);
            link.key("LEFT", Direction.END_LONG);
        }
        assertEquals(
            List.of(
                "/keypress/Up", "/keypress/Select", "/keypress/Back", "/keypress/Home", "/keypress/Info",
                "/keypress/Play", "/keypress/InstantReplay", "/keypress/ChannelUp", "/keydown/Left", "/keyup/Left"
            ),
            roku.posts
        );
    }

    @Test
    public void aKeyTheRokuDoesNotHaveIsUnsupported() throws Exception {
        try (TvLink link = open()) {
            for (String key : List.of("NUM_1", "INPUT", "MEDIA_NEXT")) {
                assertEquals(key, TvError.UNSUPPORTED, code(() -> link.key(key, Direction.SHORT)));
            }
            assertEquals(TvError.UNSUPPORTED, code(() -> link.launch("https://example.com/a")));
        }
        assertTrue(roku.posts.isEmpty());
    }

    @Test
    public void volumeIsUnsupportedWhenThePlayerSaysItHasNone() throws Exception {
        for (String no : List.of("supports-cec-audio-volume-control", "supports-audio-volume-control")) {
            roku.info(FakeRoku.SERIAL, PLAYER + "<" + no + ">false</" + no + ">");
            try (TvLink link = open()) {
                for (String key : List.of("VOLUME_UP", "VOLUME_DOWN", "MUTE")) {
                    assertEquals(TvError.UNSUPPORTED, code(() -> link.key(key, Direction.SHORT)));
                }
            }
        }
        assertTrue(roku.posts.isEmpty());
    }

    @Test
    public void volumeIsSentWhenTheDeviceMayHaveIt() throws Exception {
        String noCec = "<supports-cec-audio-volume-control>false</supports-cec-audio-volume-control>";
        for (String fields : List.of(
            "",
            PLAYER,
            "<is-tv>true</is-tv>" + noCec,
            PLAYER + noCec + "<supports-audio-volume-control>true</supports-audio-volume-control>"
        )) {
            roku.info(FakeRoku.SERIAL, fields);
            roku.posts.clear();
            try (TvLink link = open()) {
                link.key("VOLUME_UP", Direction.SHORT);
                link.key("MUTE", Direction.SHORT);
            }
            assertEquals(fields, List.of("/keypress/VolumeUp", "/keypress/VolumeMute"), roku.posts);
        }
    }

    @Test
    public void aRefusedKeyFailsAndARefusedVolumeDoesNot() throws Exception {
        roku.status("/keypress/Up", "503 Busy");
        roku.status("/keypress/VolumeUp", "503 Busy");
        try (TvLink link = open()) {
            assertEquals(TvError.FAILED, code(() -> link.key("UP", Direction.SHORT)));
            link.key("VOLUME_UP", Direction.SHORT);
            assertTrue(link.isOpen());
        }
    }

    @Test
    public void aKeyWithoutAnAnswerIsUncertainAndGoesOnce() throws Exception {
        TvLink link = open();
        roku.replies.put("/keypress/Up", out -> {});
        assertEquals(TvError.UNCERTAIN, code(() -> link.key("UP", Direction.SHORT)));
        assertEquals(List.of("/keypress/Up"), roku.posts);
        assertFalse(link.isOpen());
        assertEquals(List.of("closed"), listener.closed);
    }

    @Test
    public void aDeviceThatLeftIsUnreachable() throws Exception {
        TvLink link = open();
        roku.close();
        assertEquals(TvError.UNREACHABLE, code(() -> link.key("UP", Direction.SHORT)));
        assertFalse(link.isOpen());
        assertEquals(TvError.UNREACHABLE, code(() -> link.key("UP", Direction.SHORT)));
        assertEquals(List.of("closed"), listener.closed);
    }

    /** Without the wait, a device that left could still answer the next command. */
    @Test
    public void aClosedFakeNoLongerWaitsForConnections() throws Exception {
        AtomicBoolean left = new AtomicBoolean();
        ServerSocket slow = new ServerSocket(0, 50, InetAddress.getLoopbackAddress()) {
            @Override
            public Socket accept() throws IOException {
                try {
                    return super.accept();
                } finally {
                    LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(200));
                    left.set(true);
                }
            }
        };
        new FakeRoku(slow).close();
        assertTrue(left.get());
    }

    // --- text ---------------------------------------------------------------------------------------

    @Test
    public void typesAccentsAndSymbolsEncoded() throws Exception {
        try (TvLink link = open()) {
            link.text("Aé +/\uD83D\uDE00");
        }
        assertEquals(
            List.of(
                "/keypress/Lit_A", "/keypress/Lit_%C3%A9", "/keypress/Lit_%20", "/keypress/Lit_%2B", "/keypress/Lit_%2F",
                "/keypress/Lit_%F0%9F%98%80"
            ),
            roku.posts
        );
    }

    @Test
    public void aNewTextSendsOnlyTheDifference() throws Exception {
        try (TvLink link = open()) {
            link.text("olá");
            roku.posts.clear();
            link.text("oleo");
            assertEquals(List.of("/keypress/Backspace", "/keypress/Lit_e", "/keypress/Lit_o"), roku.posts);
            roku.posts.clear();
            link.text("ol");
            link.text("");
            assertEquals(List.of("/keypress/Backspace", "/keypress/Backspace", "/keypress/Backspace", "/keypress/Backspace"), roku.posts);
        }
    }

    @Test
    public void theTypedTextOutlivesTheSession() throws Exception {
        PairedTv tv = pair();
        try (TvLink link = family.open(tv, listener)) {
            link.text("ab");
        }
        roku.posts.clear();
        try (TvLink link = family.open(tv, listener)) {
            link.text("abc");
        }
        assertEquals(List.of("/keypress/Lit_c"), roku.posts);
    }

    @Test
    public void leavingTheFieldStartsANewText() throws Exception {
        PairedTv tv = pair();
        try (TvLink link = family.open(tv, listener)) {
            link.text("a");
            link.key("OK", Direction.SHORT);
            link.key("VOLUME_UP", Direction.SHORT);
            link.text("ab");
        }
        assertEquals(
            List.of("/keypress/Lit_a", "/keypress/Select", "/keypress/VolumeUp", "/keypress/Lit_a", "/keypress/Lit_b"),
            roku.posts
        );
        roku.posts.clear();
        roku.xml("/query/active-app", "<active-app><app id=\"12\">Netflix</app></active-app>");
        try (TvLink link = family.open(tv, listener)) {
            link.text("ab");
        }
        assertEquals(List.of("/keypress/Lit_a", "/keypress/Lit_b"), roku.posts);
    }

    @Test
    public void anUnrelatedTextAfterAPauseIsANewField() throws Exception {
        limits.textIdleMs = -1;
        try (TvLink link = open()) {
            link.text("a");
            link.text("ab");
            link.text("x");
        }
        assertEquals(List.of("/keypress/Lit_a", "/keypress/Lit_b", "/keypress/Lit_x"), roku.posts);
    }

    @Test
    public void aTextCutInTheMiddleIsUncertainAndContinuesFromThere() throws Exception {
        PairedTv tv = pair();
        TvLink link = family.open(tv, listener);
        roku.status("/keypress/Lit_c", "503 Busy");
        assertEquals(TvError.UNCERTAIN, code(() -> link.text("abc")));
        roku.replies.remove("/keypress/Lit_c");
        roku.posts.clear();
        link.text("abc");
        assertEquals(List.of("/keypress/Lit_c"), roku.posts);
    }

    // --- apps ---------------------------------------------------------------------------------------

    @Test
    public void listsAndOpensTheAppsOfTheRoku() throws Exception {
        roku.xml(
            "/query/apps",
            "<?xml version=\"1.0\" encoding=\"UTF-8\" ?>\n<apps>\n\t<app id=\"12\" type=\"appl\">Netflix</app>\n" +
                "\t<app id=\"tvinput.hdmi1\">V\u00eddeo &amp; HDMI</app>\n\t<app>Sem id</app>\n</apps>"
        );
        try (TvLink link = open()) {
            assertEquals(
                List.of(new TvApp("roku.app.id12", "Netflix"), new TvApp("roku.app.idtvinput.hdmi1", "V\u00eddeo & HDMI")),
                link.apps()
            );
            link.launchApp("roku.app.id12");
            link.launchApp("roku.app.idtvinput.hdmi1");
            assertEquals(TvError.INVALID, code(() -> link.launchApp("12")));
        }
        assertEquals(List.of("/launch/12", "/launch/tvinput.hdmi1"), roku.posts);
        assertEquals("roku.app.idtvinput.hdmi1", listener.states.get(listener.states.size() - 1).app());
    }

    @Test
    public void listsOnlyTheInputsOfTheRokuAndChangesToOneOfThem() throws Exception {
        roku.xml(
            "/query/apps",
            "<apps><app id=\"tvinput.hdmi1\" type=\"tvin\">Videogame</app><app id=\"tvinput.cvbs\" type=\"tvin\"></app>" +
                "<app id=\"tvinput.dtv\" type=\"tvin\">Antena</app><app id=\"12\" type=\"appl\">Netflix</app></apps>"
        );
        try (TvLink link = open()) {
            assertEquals(null, link.inputs().current());
            roku.xml("/query/active-app", "<active-app><app id=\"tvinput.hdmi1\">Videogame</app></active-app>");
            assertEquals(
                new TvInput.Listed(
                    List.of(
                        new TvInput("tvinput.hdmi1", "hdmi", 1, "Videogame"),
                        new TvInput("tvinput.cvbs", "av", null, null),
                        new TvInput("tvinput.dtv", "antenna", null, "Antena")
                    ),
                    "tvinput.hdmi1"
                ),
                link.inputs()
            );
            link.selectInput("tvinput.dtv");
            assertEquals(TvError.INVALID, code(() -> link.selectInput("tvinput.hdmi2")));
            assertEquals(TvError.INVALID, code(() -> link.selectInput("12")));
        }
        assertEquals(List.of("/launch/tvinput.dtv"), roku.posts);
    }

    @Test
    public void aRokuPlayerListsNoInput() throws Exception {
        roku.xml("/query/apps", "<apps><app id=\"12\" type=\"appl\">Netflix</app></apps>");
        try (TvLink link = open()) {
            assertEquals(new TvInput.Listed(List.of(), null), link.inputs());
        }
    }

    @Test
    public void theIdOfAnAppCannotChangeThePath() throws Exception {
        roku.xml("/query/apps", "<apps><app id=\"../keypress/Home?a b\">App</app></apps>");
        try (TvLink link = open()) {
            link.launchApp(link.apps().get(0).id());
        }
        assertEquals(List.of("/launch/..%2Fkeypress%2FHome%3Fa%20b"), roku.posts);
    }

    @Test
    public void anAppListThatIsNotOneFails() throws Exception {
        roku.xml("/query/apps", "<html></html>");
        try (TvLink link = open()) {
            assertEquals(TvError.FAILED, code(link::apps));
        }
    }

    // --- what the client accepts --------------------------------------------------------------------

    @Test
    public void aRedirectIsNotFollowed() throws Exception {
        try (FakeRoku other = new FakeRoku()) {
            FakeRoku.Reply redirect = out ->
                out.write(
                    ("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:" + other.port() + "/x\r\nContent-Length: 0\r\n\r\n").getBytes(
                        StandardCharsets.US_ASCII
                    )
                );
            roku.replies.put("/keypress/Up", redirect);
            try (TvLink link = open()) {
                assertEquals(TvError.FAILED, code(() -> link.key("UP", Direction.SHORT)));
            }
            roku.replies.put("/query/device-info", redirect);
            assertEquals(TvError.UNREACHABLE, code(this::pair));
            assertTrue(other.requests.isEmpty());
        }
    }

    @Test(timeout = 20_000)
    public void anEndlessBodyIsCut() throws Exception {
        roku.replies.put("/query/device-info", out -> {
            out.write("HTTP/1.1 200 OK\r\n\r\n<device-info>".getBytes(StandardCharsets.US_ASCII));
            byte[] more = new byte[1024];
            while (true) {
                out.write(more);
            }
        });
        assertEquals(TvError.UNREACHABLE, code(this::pair));
        roku.replies.put("/query/device-info", out ->
            out.write("HTTP/1.1 200 OK\r\nContent-Length: 999999999\r\n\r\n".getBytes(StandardCharsets.US_ASCII))
        );
        assertEquals(TvError.UNREACHABLE, code(this::pair));
    }

    /** Each byte comes well before any silence limit: only the time in all ends it. */
    @Test(timeout = 20_000)
    public void aSlowAnswerIsCutByTheTimeInAll() {
        family = family(roku.port(), 400);
        roku.replies.put("/query/device-info", out -> {
            while (true) {
                out.write('H');
                try {
                    Thread.sleep(50);
                } catch (InterruptedException e) {
                    return;
                }
            }
        });
        long start = System.nanoTime();
        assertEquals(TvError.UNREACHABLE, code(this::pair));
        assertTrue(System.nanoTime() - start < 5_000_000_000L);
    }

    @Test
    public void readsAnAnswerInChunks() throws Exception {
        String one = "<device-info><serial-number>" + FakeRoku.SERIAL;
        String two = "</serial-number></device-info>";
        roku.replies.put("/query/device-info", out ->
            out.write(
                ("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
                    Integer.toHexString(one.length()) + ";a=b\r\n" + one + "\r\n" +
                    Integer.toHexString(two.length()) + "\r\n" + two + "\r\n0\r\n\r\n").getBytes(StandardCharsets.US_ASCII)
            )
        );
        assertEquals(FakeRoku.SERIAL, pair().data().get(PairedTv.CERTIFICATE));
    }

    @Test
    public void whatIsNotAnHttpAnswerOrIsCompressedIsUnreachable() {
        for (String answer : List.of(
            "",
            "SSH-2.0-x\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\n<device-info>",
            "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n",
            "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 0\r\n\r\n"
        )) {
            roku.replies.put("/query/device-info", out -> out.write(answer.getBytes(StandardCharsets.US_ASCII)));
            assertEquals(answer, TvError.UNREACHABLE, code(this::pair));
        }
    }

    @Test
    public void anXmlWithADoctypeIsRefused() throws Exception {
        try (FakeRoku other = new FakeRoku()) {
            String rest = "<device-info><serial-number>&s;</serial-number></device-info>";
            roku.xml(
                "/query/device-info",
                "<!DOCTYPE device-info [<!ENTITY s SYSTEM \"http://127.0.0.1:" + other.port() + "/s\">]>" + rest
            );
            assertEquals(TvError.UNREACHABLE, code(this::pair));
            roku.xml("/query/device-info", "<!DOCTYPE device-info [<!ENTITY s \"X000000TEST1\">]>" + rest);
            assertEquals(TvError.UNREACHABLE, code(this::pair));
            roku.xml("/query/device-info", "<!DOCTYPE device-info>" + rest.replace("&s;", "X000000TEST1"));
            assertEquals(TvError.UNREACHABLE, code(this::pair));
            assertTrue(other.requests.isEmpty());
        }
    }

    @Test
    public void anXmlOfAnotherShapeIsUnreachable() {
        String deep = "<a>".repeat(4_000);
        for (String body : List.of("", "{}", "<html/>", "<device-info>", deep)) {
            roku.xml("/query/device-info", body);
            assertEquals(TvError.UNREACHABLE, code(this::pair));
        }
    }
}
