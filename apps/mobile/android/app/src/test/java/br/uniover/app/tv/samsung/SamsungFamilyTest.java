package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.os.SystemClock;
import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.CancelledWake;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvRules;
import br.uniover.app.tv.core.TvSearch;
import br.uniover.app.tv.core.TvState;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.PrintStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.LockSupport;
import java.util.function.Predicate;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Rule;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;
import org.robolectric.shadows.ShadowLog;

/**
 * Every connection goes to a fake TV on loopback, which only the rule injected here accepts. Both sides use the TLS of
 * the JDK: a Conscrypt server needs reflection that the JDK refuses.
 */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungFamilyTest {

    private static final String KEYBOARD_OPEN = "{\"event\":\"ms.remote.imeStart\"}";
    private static final String KEYBOARD_CLOSED = "{\"event\":\"ms.remote.imeEnd\"}";
    private static final String REFUSAL = "{\"event\":\"ms.error\",\"data\":{\"message\":\"no\"}}";

    @ClassRule
    public static final TemporaryFolder keys = new TemporaryFolder();

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private static File ownKeys;
    private static File otherKeys;

    private final TvLimits limits = new TvLimits();
    private final SamsungOptions options = new SamsungOptions();
    private final MemoryVault vault = new MemoryVault();
    private final BlockingQueue<TvState> states = new LinkedBlockingQueue<>();
    private final BlockingQueue<String> closed = new LinkedBlockingQueue<>();
    private final List<AutoCloseable> open = new ArrayList<>();
    private final TvLink.Listener listener = new TvLink.Listener() {
        @Override
        public void onState(TvState state) {
            states.add(state);
        }

        @Override
        public void onClosed(TvError why) {
            closed.add(why == null ? "closed" : why.code);
        }
    };
    private FakeSamsungTv tv;
    private SamsungFamily family;

    @BeforeClass
    public static void makeCertificates() throws Exception {
        ownKeys = FakeSamsungTv.keys(new File(keys.getRoot(), "own"));
        otherKeys = FakeSamsungTv.keys(new File(keys.getRoot(), "other"));
    }

    @Before
    public void setUp() throws Exception {
        tv = new FakeSamsungTv(ownKeys);
        tv.ports(options);
        options.ssdpListenMs = 200;
        options.volumeSettleMs = 50;
        options.powerPollMs = 20;
        family = family(InetAddress::isLoopbackAddress);
    }

    @After
    public void tearDown() throws Exception {
        for (AutoCloseable one : open) {
            one.close();
        }
        tv.close();
    }

    private SamsungFamily family(AddressRules.Check rule) {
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
        return new SamsungFamily(folder.getRoot(), vault, new Dialer(network, rule), network, limits, options);
    }

    private static InetAddress here() {
        return InetAddress.getLoopbackAddress();
    }

    private static String code(ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    private static <T> T next(BlockingQueue<T> queue) throws Exception {
        T value = queue.poll(5, TimeUnit.SECONDS);
        assertNotNull("nothing arrived", value);
        return value;
    }

    private JSONObject params() throws Exception {
        return new JSONObject(next(tv.received)).getJSONObject("params");
    }

    private TvState stateWhere(Predicate<TvState> wanted) throws Exception {
        TvState state = next(states);
        while (!wanted.test(state)) {
            state = next(states);
        }
        return state;
    }

    private PairedTv pair() throws Exception {
        try (TvPairing pairing = family.pair(here())) {
            PairedTv accepted = pairing.finish(null);
            next(tv.openings);
            return new PairedTv("tv", "samsung", accepted.name(), accepted.address(), accepted.mac(), accepted.data());
        }
    }

    private TvLink open(PairedTv paired) throws Exception {
        TvLink link = family.open(paired, listener);
        open.add(link);
        return link;
    }

    private TvLink open() throws Exception {
        return open(pair());
    }

    // --- pairing ----------------------------------------------------------------------------------

    @Test
    public void asksToAllowThisPhoneAndKeepsWhatTheTvGives() throws Exception {
        try (TvPairing pairing = family.pair(here())) {
            assertEquals(TvPairing.Method.ALLOW, pairing.method());
            PairedTv paired = pairing.finish(null);
            assertEquals("[TV] Test", paired.name());
            assertEquals("02:00:5e:10:20:30", paired.mac());
            assertEquals(FakeSamsungTv.TOKEN, paired.data().get(SamsungFamily.TOKEN));
            assertEquals(64, paired.data().get(PairedTv.CERTIFICATE).length());
        }
        String name = Base64.getEncoder().encodeToString("UniOver Phone".getBytes(StandardCharsets.UTF_8));
        assertEquals("GET /api/v2/channels/samsung.remote.control?name=" + name + " HTTP/1.1", next(tv.openings));
    }

    @Test
    public void theTvSaysWhichOneItIsWhateverThePairing() throws Exception {
        PairedTv first = pair();
        tv.givenToken = "50607080";
        assertEquals(FakeSamsungTv.DEVICE, family.identity(first));
        assertEquals(FakeSamsungTv.DEVICE, family.identity(pair()));
        tv.identity = "\"id\":\"UUID:" + FakeSamsungTv.DEVICE.toUpperCase(Locale.ROOT) + "\",";
        assertEquals("another field and other letters", FakeSamsungTv.DEVICE, family.identity(pair()));
    }

    @Test
    public void aTvPairedBeforeTellsWhichOneItIsInTheNextSession() throws Exception {
        for (String said : List.of("", "\"duid\":\"\",", "\"duid\":\"<b>\",")) {
            tv.identity = said;
            assertNull(family.identity(open().tv()));
        }
        PairedTv before = pair();
        tv.identity = FakeSamsungTv.DUID;
        assertNull(family.identity(before));
        assertEquals(FakeSamsungTv.DEVICE, family.identity(open(before).tv()));
    }

    @Test
    public void aRefusalAndAQuestionTheTvGaveUpEndThePairing() throws Exception {
        for (Map.Entry<FakeSamsungTv.Allow, String> end : Map.of(
            FakeSamsungTv.Allow.REFUSE,
            TvError.REFUSED_AT_ONCE,
            FakeSamsungTv.Allow.GIVE_UP,
            TvError.NO_ANSWER,
            FakeSamsungTv.Allow.CUT,
            TvError.UNREACHABLE
        ).entrySet()) {
            tv.allow = end.getKey();
            try (TvPairing pairing = family.pair(here())) {
                assertEquals(end.getValue(), code(() -> pairing.finish(null)));
            }
        }
    }

    @Test
    public void silenceEndsThePairingAtItsLimit() throws Exception {
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        limits.pairWaitMs = 200;
        try (TvPairing pairing = family.pair(here())) {
            assertEquals(TvError.NO_ANSWER, code(() -> pairing.finish(null)));
        }
    }

    @Test
    public void givingUpEndsAPairingThatWaits() throws Exception {
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        TvPairing pairing = family.pair(here());
        CompletableFuture<String> ended = CompletableFuture.supplyAsync(() -> code(() -> pairing.finish(null)));
        Thread.sleep(100);
        pairing.close();
        assertEquals(TvError.PAIR_CLOSED, ended.get(5, TimeUnit.SECONDS));
    }

    @Test
    public void anAcceptThatTakesTimeIsWaitedFor() throws Exception {
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        try (TvPairing pairing = family.pair(here())) {
            CompletableFuture<PairedTv> paired = CompletableFuture.supplyAsync(() -> {
                try {
                    return pairing.finish(null);
                } catch (TvError e) {
                    throw new IllegalStateException(e);
                }
            });
            Thread.sleep(300);
            tv.accept();
            assertEquals(FakeSamsungTv.TOKEN, paired.get(5, TimeUnit.SECONDS).data().get(SamsungFamily.TOKEN));
        }
    }

    @Test
    public void onlyASamsungTvIsPairedOrFound() throws Exception {
        List<String> found = new ArrayList<>();
        TvSearch search = family.identified(
            new TvSearch() {
                @Override
                public boolean stopped() {
                    return false;
                }

                @Override
                public void found(String name, InetAddress address) {
                    found.add(name);
                }
            }
        );
        search.found(null, here());
        tv.page("/api/v2/", "{\"device\":{\"type\":\"Another\",\"name\":\"Speaker\"}}");
        search.found(null, here());
        assertEquals(List.of("[TV] Test"), found);
        assertEquals(TvError.UNREACHABLE, code(() -> family.pair(here())));
        assertTrue(tv.openings.isEmpty());
    }

    @Test
    public void anAddressOutsideTheRulesIsNotReached() throws Exception {
        family = family(address -> false);
        assertEquals(TvError.UNREACHABLE, code(() -> family.pair(here())));
        assertTrue(tv.requests.isEmpty());
    }

    // --- opening ----------------------------------------------------------------------------------

    @Test
    public void opensWithTheTokenAndKeepsARenewedOne() throws Exception {
        PairedTv paired = pair();
        tv.givenToken = "50607080";
        TvLink link = open(paired);
        assertTrue(next(tv.openings).endsWith("&token=" + FakeSamsungTv.TOKEN + " HTTP/1.1"));
        assertEquals("50607080", link.tv().data().get(SamsungFamily.TOKEN));
        assertEquals("on", stateWhere(state -> !state.power().equals("unknown")).power());
        assertTrue(link.isOpen());
    }

    @Test
    public void anotherCertificateGetsNoToken() throws Exception {
        PairedTv paired = pair();
        try (FakeSamsungTv other = new FakeSamsungTv(otherKeys)) {
            other.ports(options);
            assertEquals(TvError.NOT_PAIRED, code(() -> family.open(paired, listener)));
            assertNull(other.openings.poll(200, TimeUnit.MILLISECONDS));
        }
        // The TV itself is not marked by what happened at its address.
        tv.ports(options);
        assertTrue(open(paired).isOpen());
    }

    @Test
    public void aTvThatForgotThePhoneIsAskedAgainOnlyByAPairing() throws Exception {
        // One question the TV gave up is enough here: the long rest starts at once.
        options.silentOpenings = 1;
        for (FakeSamsungTv.Allow answer : List.of(FakeSamsungTv.Allow.REFUSE, FakeSamsungTv.Allow.GIVE_UP)) {
            tv.allow = FakeSamsungTv.Allow.ACCEPT;
            PairedTv paired = pair();
            tv.knownToken = null;
            tv.allow = answer;
            limits.connectMs = 200;
            options.acceptMs = 400;
            // Only a refusal says that the phone is not paired.
            String told = answer == FakeSamsungTv.Allow.REFUSE ? TvError.NOT_PAIRED : TvError.UNREACHABLE;
            assertEquals(told, code(() -> family.open(paired, listener)));
            next(tv.openings);
            assertEquals(told, code(() -> family.open(paired, listener)));
            // Also after the app starts again.
            family = family(InetAddress::isLoopbackAddress);
            assertEquals(told, code(() -> family.open(paired, listener)));
            assertNull(answer.name(), tv.openings.poll(100, TimeUnit.MILLISECONDS));

            limits.connectMs = 5_000;
            tv.allow = FakeSamsungTv.Allow.ACCEPT;
            tv.knownToken = FakeSamsungTv.TOKEN;
            assertTrue(open(pair()).isOpen());
            next(tv.openings);
        }
    }

    @Test
    public void aSilentTvInStandbyMayBeOpenedAgain() throws Exception {
        PairedTv paired = pair();
        tv.knownToken = null;
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        tv.power = "standby";
        limits.connectMs = 200;
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        tv.power = "on";
        tv.knownToken = FakeSamsungTv.TOKEN;
        limits.connectMs = 5_000;
        assertTrue(open(paired).isOpen());
    }

    @Test
    public void aTvInStandbyThatGivesUpMayBeOpenedAgain() throws Exception {
        PairedTv paired = pair();
        tv.knownToken = null;
        tv.allow = FakeSamsungTv.Allow.GIVE_UP;
        tv.power = "standby";
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        tv.power = "on";
        tv.knownToken = FakeSamsungTv.TOKEN;
        assertTrue(open(paired).isOpen());
    }

    @Test
    public void aRefusalInStandbyStillNeedsAPairing() throws Exception {
        PairedTv paired = pair();
        tv.knownToken = null;
        tv.allow = FakeSamsungTv.Allow.REFUSE;
        tv.power = "standby";
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(paired, listener)));
        tv.knownToken = FakeSamsungTv.TOKEN;
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(paired, listener)));
    }

    /** Opens on a TV that says nothing and gives up in the middle, as the app does when it closes. */
    private String cutOpening(PairedTv paired) throws Exception {
        tv.openings.clear();
        tv.knownToken = null;
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        BlockingQueue<String> ended = new LinkedBlockingQueue<>();
        Thread opening = new Thread(() -> ended.add(code(() -> family.open(paired, listener))));
        opening.start();
        next(tv.openings);
        opening.interrupt();
        String code = next(ended);
        tv.knownToken = FakeSamsungTv.TOKEN;
        return code;
    }

    @Test
    public void anOpeningCutByTheAppCountsAsASilence() throws Exception {
        options.silentRestMs = new long[] { 0 };
        PairedTv paired = pair();
        open(paired).close();
        assertEquals(TvError.UNREACHABLE, cutOpening(paired));
        open(paired).close();
        assertEquals(TvError.UNREACHABLE, cutOpening(paired));
        assertEquals(TvError.UNREACHABLE, cutOpening(paired));
        // Three in a row: the question may be on the screen, and it is not shown again by itself.
        assertEquals(TvError.UNREACHABLE, cutOpening(paired));
        tv.openings.clear();
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        assertTrue(tv.openings.isEmpty());
    }

    @Test
    public void aSlowAcceptBecomesTheSession() throws Exception {
        PairedTv paired = pair();
        tv.knownToken = null;
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        limits.connectMs = 200;
        options.acceptMs = 5_000;
        CompletableFuture<Void> later = CompletableFuture.runAsync(() -> {
            try {
                Thread.sleep(600);
                tv.accept();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        assertTrue(open(paired).isOpen());
        later.get(5, TimeUnit.SECONDS);
        assertEquals(1, tv.openings.size());
    }

    @Test
    public void aKnownTokenAcceptedWithinTheConnectionAllowanceIsNotAnnounced() throws Exception {
        PairedTv paired = pair();
        tv.knownToken = null;
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        limits.connectMs = 5_000;
        List<String> announced = new CopyOnWriteArrayList<>();
        options.notice = id -> {
            announced.add(id);
            return result -> {};
        };
        CompletableFuture<Void> later = CompletableFuture.runAsync(() -> {
            try {
                next(tv.openings);
                Thread.sleep(options.noticeDelayMs * 3);
                tv.accept();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        assertTrue(open(paired).isOpen());
        later.get(5, TimeUnit.SECONDS);
        assertEquals(List.of(), announced);
    }

    @Test
    public void saysWhenTheTvEndsTheSession() throws Exception {
        TvLink link = open();
        tv.close();
        assertEquals("closed", next(closed));
        assertFalse(link.isOpen());
        assertEquals(TvError.UNREACHABLE, code(() -> link.key("OK", TvLink.Direction.SHORT)));
    }

    /** Without the wait, a TV that left could still take the next connection. */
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
        new FakeSamsungTv(ownKeys, slow).close();
        assertTrue(left.get());
    }

    @Test
    public void aTvThatStopsAnsweringPingsIsGoneAndOneThatNeverDidIsNot() throws Exception {
        limits.silenceMs = 200;
        TvLink link = open();
        assertNull(closed.poll(700, TimeUnit.MILLISECONDS));
        assertTrue(link.isOpen());
        tv.frame(0x8A, "");
        assertEquals("closed", next(closed));
        assertFalse(link.isOpen());
    }

    // --- commands ---------------------------------------------------------------------------------

    @Test
    public void pressesTheKeysOfTheRemote() throws Exception {
        TvLink link = open();
        String[][] wanted = {
            { "OK", "SHORT", "Click", "KEY_ENTER" },
            { "VOLUME_UP", "START_LONG", "Press", "KEY_VOLUP" },
            { "VOLUME_UP", "END_LONG", "Release", "KEY_VOLUP" },
            { "NUM_7", "SHORT", "Click", "KEY_7" },
        };
        for (String[] one : wanted) {
            link.key(one[0], TvLink.Direction.valueOf(one[1]));
            JSONObject params = params();
            assertEquals(one[2], params.getString("Cmd"));
            assertEquals(one[3], params.getString("DataOfCmd"));
            assertEquals("SendRemoteKey", params.getString("TypeOfRemote"));
        }
        assertEquals(TvError.UNSUPPORTED, code(() -> link.key("POWER", TvLink.Direction.SHORT)));
    }

    @Test
    public void everyKeyThePageMayPressExists() {
        for (String key : TvRules.KEYS) {
            assertNotNull(key, SamsungKeys.name(key));
        }
    }

    @Test
    public void textGoesToAnOpenKeyboard() throws Exception {
        tv.firstEvent = KEYBOARD_OPEN;
        TvLink link = open();
        link.text("caf\u00e9 7");
        assertEquals("custom.remote.textReceived", params().getString("event"));
        JSONObject params = params();
        assertEquals("SendInputString", params.getString("TypeOfRemote"));
        assertEquals(
            "caf\u00e9 7",
            new String(Base64.getDecoder().decode(params.getString("Cmd")), StandardCharsets.UTF_8)
        );
        link.text("");
        assertEquals("", params().getString("Cmd"));
    }

    @Test
    public void textIsNotSentToAClosedKeyboard() throws Exception {
        tv.firstEvent = KEYBOARD_CLOSED;
        TvLink link = open();
        // The pong proves that what came before it was read.
        tv.frame(0x89, "read");
        next(tv.pongs);
        assertEquals(TvError.TEXT_CHANGED, code(() -> link.text("hello")));
        assertNull(tv.received.poll(100, TimeUnit.MILLISECONDS));
    }

    /** The TV says these, and the phone read them: the pong proves it. */
    private void told(String... events) throws Exception {
        for (String event : events) {
            tv.say(event);
        }
        tv.frame(0x89, "read");
        next(tv.pongs);
    }

    /** How many texts reached the TV since the last count. */
    private int texts() {
        List<String> all = new ArrayList<>();
        tv.received.drainTo(all);
        return (int) all.stream().filter(one -> one.contains("SendInputString")).count();
    }

    @Test
    public void textToAnUnknownKeyboardGoesByTheAnswerOfTheTv() throws Exception {
        options.textAnswerMs = 5_000;
        PairedTv paired = pair();
        tv.textAnswer = REFUSAL;
        TvLink refused = open(paired);
        assertEquals(TvError.UNSUPPORTED, code(() -> refused.text("hello")));
        tv.textAnswer = KEYBOARD_OPEN;
        open(paired).text("hello");
    }

    @Test
    public void tenTextsOnASilentTvTakeOneWait() throws Exception {
        options.textAnswerMs = 500;
        TvLink link = open();
        long began = System.nanoTime();
        for (int size = 1; size <= 10; size++) {
            String text = "a".repeat(size);
            assertEquals(TvError.UNCERTAIN, code(() -> link.text(text)));
        }
        long tookMs = (System.nanoTime() - began) / 1_000_000;
        assertTrue("took " + tookMs + " ms", tookMs >= 499 && tookMs < 1_000);
        told();
        assertEquals(10, texts());
    }

    @Test
    public void aNewConnectionWaitsOnceAgain() throws Exception {
        options.textAnswerMs = 300;
        PairedTv paired = pair();
        List<Boolean> waited = new ArrayList<>();
        for (int connection = 0; connection < 2; connection++) {
            TvLink link = open(paired);
            for (int text = 0; text < 2; text++) {
                long began = System.nanoTime();
                assertEquals(TvError.UNCERTAIN, code(() -> link.text("hello")));
                waited.add(System.nanoTime() - began >= 299_000_000);
            }
        }
        assertEquals(List.of(true, false, true, false), waited);
    }

    @Test
    public void aKeyboardToldInTheMiddleChangesTheOutcome() throws Exception {
        options.textAnswerMs = 100;
        TvLink link = open();
        assertEquals(TvError.UNCERTAIN, code(() -> link.text("h")));
        told(KEYBOARD_OPEN);
        link.text("he");
        told(KEYBOARD_CLOSED);
        assertEquals(TvError.TEXT_CHANGED, code(() -> link.text("hel")));
        told(KEYBOARD_OPEN);
        link.text("hel");
        told();
        assertEquals(3, texts());
    }

    @Test
    public void aLateRefusalIsToldOnceByTheNextText() throws Exception {
        options.textAnswerMs = 100;
        TvLink link = open();
        assertEquals(TvError.UNCERTAIN, code(() -> link.text("h")));
        told(REFUSAL);
        assertEquals(TvError.UNSUPPORTED, code(() -> link.text("he")));
        assertEquals(TvError.UNCERTAIN, code(() -> link.text("hel")));
    }

    @Test
    public void aLateRefusalIsNotHiddenByAKeyboardThatClosed() throws Exception {
        options.textAnswerMs = 100;
        TvLink link = open();
        assertEquals(TvError.UNCERTAIN, code(() -> link.text("h")));
        told(REFUSAL, KEYBOARD_CLOSED);
        assertEquals(TvError.UNSUPPORTED, code(() -> link.text("he")));
        assertEquals(TvError.TEXT_CHANGED, code(() -> link.text("he")));
        told();
        assertEquals(1, texts());
    }

    @Test
    public void anErrorFromBeforeTheFirstTextIsNotItsRefusal() throws Exception {
        options.textAnswerMs = 100;
        TvLink link = open();
        told(REFUSAL);
        assertEquals(TvError.UNCERTAIN, code(() -> link.text("h")));
        assertEquals(TvError.UNCERTAIN, code(() -> link.text("he")));
    }

    @Test
    public void anAnswerInPartsIsOneMessage() throws Exception {
        TvLink link = open();
        tv.frame(0x01, "{\"event\":\"ms.rem");
        tv.frame(0x89, "between");
        assertEquals("between", next(tv.pongs));
        tv.frame(0x00, "ote.ime");
        tv.frame(0x80, "End\"}");
        tv.frame(0x89, "read");
        next(tv.pongs);
        assertEquals(TvError.TEXT_CHANGED, code(() -> link.text("hello")));
    }

    @Test
    public void aMessageAboveTheLimitEndsTheSession() throws Exception {
        options.messageMax = 1_000;
        open();
        // Only the size: the phone does not wait for the content.
        tv.raw(new byte[] { (byte) 0x81, 127, 0, 0, 0, 1, 0, 0, 0, 0 });
        assertEquals("closed", next(closed));
        open(pair());
        String part = "x".repeat(600);
        tv.frame(0x01, part);
        tv.frame(0x80, part);
        assertEquals("closed", next(closed));
    }

    @Test
    public void turnsOffWithOneKeyOnlyATvThatIsOn() throws Exception {
        options.powerRepeatMs = 0;
        TvLink link = open();
        assertEquals("off", link.powerOff());
        assertEquals("KEY_POWER", params().getString("DataOfCmd"));
        assertEquals("already_off", link.powerOff());
        tv.power = "on";
        tv.powerKeyWorks = false;
        limits.powerOffConfirmMs = 200;
        assertEquals("sent", link.powerOff());
        assertEquals("KEY_POWER", params().getString("DataOfCmd"));
        tv.power = "";
        assertEquals(TvError.UNREACHABLE, code(link::powerOff));
        tv.pages.remove("/api/v2/");
        assertEquals(TvError.UNREACHABLE, code(link::powerOff));
        assertTrue(tv.received.isEmpty());
    }

    @Test
    public void aSecondRequestToTurnOffDoesNotPressTheButtonAgain() throws Exception {
        // A TV that takes long to say that it is turning off.
        tv.powerKeyWorks = false;
        limits.powerOffConfirmMs = 100;
        PairedTv paired = pair();
        TvLink link = open(paired);
        assertEquals("sent", link.powerOff());
        assertEquals("KEY_POWER", params().getString("DataOfCmd"));
        assertEquals(TvError.UNCERTAIN, code(link::powerOff));
        // Also in a new session with the same TV.
        link.close();
        TvLink again = open(paired);
        assertEquals(TvError.UNCERTAIN, code(again::powerOff));
        assertNull(tv.received.poll(100, TimeUnit.MILLISECONDS));
        tv.power = "standby";
        assertEquals("already_off", again.powerOff());
        tv.power = "on";
        options.powerRepeatMs = 1;
        assertEquals("sent", again.powerOff());
        assertEquals("KEY_POWER", params().getString("DataOfCmd"));
    }

    @Test
    public void aRequestThatEndsStopsWaitingToTurnOn() throws Exception {
        tv.powerKeyWorks = false;
        limits.powerOffConfirmMs = 100;
        options.powerRepeatMs = 5_000;
        TvLink link = open();
        assertEquals("sent", link.powerOff());
        assertEquals("KEY_POWER", params().getString("DataOfCmd"));
        tv.power = "standby";
        TimeLeft left = new TimeLeft(SystemClock::elapsedRealtime, SystemClock.elapsedRealtime() + 60_000);
        CompletableFuture<Void> ending = CompletableFuture.runAsync(() -> {
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(200));
            CancelledWake.cancel(left);
        });
        long started = System.nanoTime();
        link.powerOn(left);
        long waitedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
        ending.get();
        assertTrue("waited " + waitedMs + " ms", waitedMs < 2_000);
        assertNull(tv.received.poll(100, TimeUnit.MILLISECONDS));
    }

    // --- apps -------------------------------------------------------------------------------------

    @Test
    public void listsTheAppsTheTvTells() throws Exception {
        tv.appsAnswer =
            "{\"event\":\"ed.installedApp.get\",\"data\":{\"data\":[" +
            "{\"appId\":\"111299001912\",\"name\":\"YouTube\"},{\"appId\":\"../key\",\"name\":\"Odd\"},{\"name\":\"None\"}]}}";
        assertEquals(List.of(new TvApp("111299001912", "YouTube")), open().apps());
    }

    @Test
    public void withoutAListItAsksForTheKnownApps() throws Exception {
        options.appListMs = 500;
        tv.page(
            "/api/v2/applications/3201907018807",
            "{\"id\":\"3201907018807\",\"name\":\"Netflix\",\"running\":false}"
        );
        assertEquals(List.of(new TvApp("3201907018807", "Netflix")), open().apps());
    }

    @Test
    public void opensAnAppByRestAndThenByTheChannel() throws Exception {
        TvLink link = open();
        tv.page("/api/v2/applications/3201907018807", "{\"ok\":true}");
        link.launchApp("3201907018807");
        assertTrue(tv.requests.contains("POST /api/v2/applications/3201907018807"));
        assertTrue(tv.received.isEmpty());
        link.launchApp("111299001912");
        JSONObject params = params();
        assertEquals("ed.apps.launch", params.getString("event"));
        assertEquals("111299001912", params.getJSONObject("data").getString("appId"));
        assertEquals(TvError.UNSUPPORTED, code(() -> link.launch("https://example.com")));
    }

    // --- volume -----------------------------------------------------------------------------------

    @Test
    public void readsTheVolumeByTheDescriptionAndAgainAfterAVolumeKey() throws Exception {
        String control = "/another/control";
        tv.page("/dmr", FakeSamsungTv.description(control));
        tv.pages.put(control, FakeSamsungTv.answer("200 OK", "<a><CurrentVolume>23</CurrentVolume></a>"));
        TvLink link = open();
        assertEquals(23, (int) stateWhere(state -> state.volume() != null).volume());
        tv.pages.put(control, FakeSamsungTv.answer("200 OK", "<a><CurrentVolume>24</CurrentVolume></a>"));
        link.key("VOLUME_UP", TvLink.Direction.SHORT);
        assertEquals(24, (int) stateWhere(state -> state.volume() != null && state.volume() != 23).volume());
    }

    @Test
    public void readsTheVolumeByTheFixedAddress() throws Exception {
        tv.pages.remove("/dmr");
        open();
        assertEquals(17, (int) stateWhere(state -> state.volume() != null).volume());
        assertFalse(tv.requests.contains("SSDP"));
    }

    @Test
    public void readsTheVolumeWhereSsdpSays() throws Exception {
        tv.pages.remove("/dmr");
        tv.pages.remove(FakeSamsungTv.VOLUME_PATH);
        tv.page("/elsewhere", FakeSamsungTv.description("/moved"));
        tv.pages.put("/moved", FakeSamsungTv.answer("200 OK", "<a><CurrentVolume>31</CurrentVolume></a>"));
        tv.location = "http://127.0.0.1:" + tv.rendererPort() + "/elsewhere";
        open();
        assertEquals(31, (int) stateWhere(state -> state.volume() != null).volume());
    }

    @Test
    public void followsNoVolumeServiceOfAnotherDevice() throws Exception {
        tv.page("/dmr", FakeSamsungTv.description("http://127.0.0.2:" + tv.rendererPort() + "/moved"));
        tv.pages.remove(FakeSamsungTv.VOLUME_PATH);
        tv.pages.put("/moved", FakeSamsungTv.answer("200 OK", "<a><CurrentVolume>31</CurrentVolume></a>"));
        tv.location = "http://127.0.0.2:" + tv.rendererPort() + "/dmr";
        SamsungVolume volume = family.volume(here());
        assertNull(volume.read());
        assertTrue(tv.requests.contains("SSDP"));
        assertFalse(tv.requests.contains("POST /moved"));
    }

    @Test
    public void asksAFewTimesAndThenLeavesATvWithoutTheServiceAlone() throws Exception {
        tv.pages.remove("/dmr");
        tv.pages.remove(FakeSamsungTv.VOLUME_PATH);
        options.volumeRetryMs = new long[] { 0, 0 };
        SamsungVolume volume = family.volume(here());
        assertNull(volume.read());
        assertEquals(0L, (long) volume.retryIn());
        assertNull(volume.read());
        assertNull(volume.retryIn());
        tv.requests.clear();
        volume.opened();
        assertNull(volume.read());
        assertTrue(tv.requests.isEmpty());
    }

    @Test
    public void aTvThatWasLeftAloneIsAskedAgainByTheUseAfterARest() throws Exception {
        String description = tv.pages.remove("/dmr");
        String service = tv.pages.remove(FakeSamsungTv.VOLUME_PATH);
        options.volumeRetryMs = new long[] { 0 };
        options.volumeRestMs = new long[] { 0 };
        SamsungVolume volume = family.volume(here());
        assertNull(volume.read());
        assertNull(volume.retryIn());
        tv.pages.put("/dmr", description);
        tv.pages.put(FakeSamsungTv.VOLUME_PATH, service);
        assertEquals(17, (int) volume.read());
    }

    @Test
    public void followsTheRemoteOfTheTvOnlyForAWhileAfterTheLastUse() throws Exception {
        options.volumeFollowMs = 100;
        options.volumeFollowForMs = 500;
        TvLink link = open();
        assertEquals(17, (int) stateWhere(state -> state.volume() != null).volume());
        tv.volume = 25;
        assertEquals(25, (int) stateWhere(state -> state.volume() != null && state.volume() != 17).volume());
        Thread.sleep(1_000);
        tv.requests.clear();
        tv.volume = 40;
        Thread.sleep(400);
        assertTrue(tv.requests.isEmpty());
        link.key("UP", TvLink.Direction.SHORT);
        assertEquals(40, (int) stateWhere(state -> state.volume() != null && state.volume() != 25).volume());
    }

    @Test
    public void hidesANumberThatTheVolumeKeysDoNotMove() throws Exception {
        options.volumeFollowForMs = 0;
        TvLink link = open();
        assertEquals(17, (int) stateWhere(state -> state.volume() != null).volume());
        for (int i = 0; i < options.volumeStillReadings; i++) {
            states.clear();
            tv.requests.clear();
            link.key("VOLUME_UP", TvLink.Direction.SHORT);
            for (int wait = 0; wait < 100 && !tv.requests.contains("POST " + FakeSamsungTv.VOLUME_PATH); wait++) {
                Thread.sleep(20);
            }
        }
        assertNull(stateWhere(state -> true).volume());
        tv.volume = 18;
        link.key("VOLUME_UP", TvLink.Direction.SHORT);
        assertEquals(18, (int) stateWhere(state -> state.volume() != null).volume());
    }

    @Test
    public void onlyKeysToOneSideAwayFromTheEndProveANumberStill() {
        StillLevel level = new StillLevel(1);
        assertTrue(level.good(30, true));
        level.pressed(true);
        level.pressed(false);
        assertTrue(level.good(30, true));
        level.pressed(true);
        assertTrue("not settled yet", level.good(30, false));
        assertTrue("moved", level.good(31, false));
        assertTrue(level.good(31, true));
        assertTrue(level.good(100, true));
        level.pressed(true);
        assertTrue("the end of the scale", level.good(100, true));
        level.pressed(false);
        assertFalse(level.good(100, true));
        assertTrue(level.good(99, false));
    }

    @Test
    public void aTvThatSleptIsAskedForItsVolumeAgain() throws Exception {
        options.volumeRetryMs = new long[] { 0 };
        String description = tv.pages.remove("/dmr");
        String service = tv.pages.remove(FakeSamsungTv.VOLUME_PATH);
        tv.power = "standby";
        PairedTv paired = pair();
        TvLink asleep = open(paired);
        stateWhere(state -> state.power().equals("off"));
        asleep.close();
        // The only try fails, and the TV counts as without the service.
        SamsungVolume volume = family.volume(here());
        assertNull(volume.read());
        assertNull(volume.retryIn());
        tv.power = "on";
        tv.pages.put("/dmr", description);
        tv.pages.put(FakeSamsungTv.VOLUME_PATH, service);
        assertNull(volume.read());
        open(paired);
        assertEquals(17, (int) stateWhere(state -> state.volume() != null).volume());
    }

    // --- secrets ----------------------------------------------------------------------------------

    @Test
    public void theTextAndTheTokenAreInNoLogAndNoError() throws Exception {
        ByteArrayOutputStream written = new ByteArrayOutputStream();
        PrintStream stream = new PrintStream(written, true);
        PrintStream out = System.out;
        PrintStream err = System.err;
        StringWriter errors = new StringWriter();
        System.setOut(stream);
        System.setErr(stream);
        ShadowLog.stream = stream;
        try {
            options.textAnswerMs = 100;
            PairedTv paired = pair();
            TvLink link = open(paired);
            errors.append(paired.toString()).append(link.toString());
            assertThrows(TvError.class, () -> link.text("typed words")).printStackTrace(new PrintWriter(errors));
            tv.say("not json " + FakeSamsungTv.TOKEN);
            tv.close();
            next(closed);
            assertThrows(TvError.class, () -> link.text("typed words")).printStackTrace(new PrintWriter(errors));
            assertThrows(TvError.class, () -> family.open(paired, listener)).printStackTrace(new PrintWriter(errors));
        } finally {
            System.setOut(out);
            System.setErr(err);
            ShadowLog.stream = null;
        }
        String all = written + errors.toString();
        String encoded = Base64.getEncoder().encodeToString("typed words".getBytes(StandardCharsets.UTF_8));
        for (String secret : List.of("typed words", encoded, FakeSamsungTv.TOKEN)) {
            assertFalse(all.contains(secret));
        }
    }
}
