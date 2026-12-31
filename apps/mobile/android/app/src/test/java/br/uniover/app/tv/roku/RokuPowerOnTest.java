package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.CancelledWake;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvState;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** Turning on a Roku on loopback, what it tells of its power, and the hardware address that the wake packet needs. */
public class RokuPowerOnTest {

    private static final String INFO = "/query/device-info";
    private static final String POWER_ON = "/keypress/PowerOn";
    private static final String WIFI = "02:00:5e:10:20:30";
    private static final String CABLE = "02:00:5e:10:20:31";
    private static final PairedTv OLD =
        new PairedTv("tv", "roku", "Sala", "127.0.0.1", null, Map.of(PairedTv.CERTIFICATE, FakeRoku.SERIAL));

    private final List<TvState> states = new CopyOnWriteArrayList<>();
    private final AtomicInteger ends = new AtomicInteger();
    private final AtomicInteger helps = new AtomicInteger();
    /** Runs before each connection to the Roku. */
    private volatile Runnable whenDialing = () -> {};
    private FakeRoku roku;
    private RokuFamily family;

    @Before
    public void setUp() throws Exception {
        roku = new FakeRoku();
        family = family(10_000);
    }

    @After
    public void tearDown() throws Exception {
        roku.close();
    }

    private RokuFamily family(long powerOnMs) {
        NetworkAccess network = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return null;
            }

            @Override
            public void bind(Socket socket) {
                whenDialing.run();
            }

            @Override
            public void bind(DatagramSocket socket) {}
        };
        return new RokuFamily(
            new Dialer(network, InetAddress::isLoopbackAddress),
            new TvLimits(),
            new RokuOptions(roku.port(), 2_000, 5_000, 16 * 1024, powerOnMs, 5),
            helps::incrementAndGet
        );
    }

    private TvLink open() throws TvError {
        return family.open(
            OLD,
            new TvLink.Listener() {
                @Override
                public void onState(TvState state) {
                    states.add(state);
                }

                @Override
                public void onClosed(TvError why) {
                    ends.incrementAndGet();
                }
            }
        );
    }

    private void mode(String mode) {
        mode(true, mode);
    }

    private void mode(boolean tv, String mode) {
        roku.info(FakeRoku.SERIAL, "<is-tv>" + tv + "</is-tv><power-mode>" + mode + "</power-mode>");
    }

    /** The Roku takes the key and says that it is on only after this many other answers. */
    private void turnsOnAfter(boolean tv, int answers) {
        roku.replies.put(POWER_ON, out -> {
            FakeRoku.Reply off = roku.replies.get(INFO);
            AtomicInteger left = new AtomicInteger(answers);
            roku.replies.put(INFO, answer -> {
                if (left.getAndDecrement() > 0) {
                    off.write(answer);
                } else {
                    mode(tv, "PowerOn");
                    roku.replies.get(INFO).write(answer);
                }
            });
            out.write(FakeRoku.answer("200 OK", ""));
        });
    }

    private List<String> powers() {
        return states.stream().map(TvState::power).distinct().collect(Collectors.toList());
    }

    private String mac(String fields) throws Exception {
        roku.info(FakeRoku.SERIAL, fields);
        try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
            return pairing.finish(null).mac();
        }
    }

    // --- the key ------------------------------------------------------------------------------------

    @Test(timeout = 20_000)
    public void aRokuThatIsOffGetsOneKeyAndIsFollowedUntilItIsOn() throws Exception {
        for (String mode : List.of("Ready", "DisplayOff", "PowerOff")) {
            mode(mode);
            turnsOnAfter(true, 2);
            roku.posts.clear();
            states.clear();
            try (TvLink link = open()) {
                link.powerOn();
                assertTrue(link.isOpen());
            }
            assertEquals(mode, List.of(POWER_ON), roku.posts);
            assertEquals(mode, List.of("off", "on"), powers());
        }
    }

    @Test
    public void aRokuThatIsOnGetsNoKey() throws Exception {
        mode("PowerOn");
        try (TvLink link = open()) {
            link.powerOn();
        }
        assertTrue(roku.posts.isEmpty());
        assertEquals(List.of("on"), powers());
    }

    @Test
    public void aRokuThatDoesNotTellItsModeGetsNoKey() throws Exception {
        try (TvLink link = open()) {
            link.powerOn();
        }
        assertTrue(roku.posts.isEmpty());
        assertEquals(List.of("unknown"), powers());
    }

    /** It turns the TV on by the HDMI, but its own mode still says nothing about the screen. */
    @Test(timeout = 20_000)
    public void aPlayerThatIsOffGetsTheKeyAndTellsNoPower() throws Exception {
        mode(false, "Ready");
        turnsOnAfter(false, 0);
        try (TvLink link = open()) {
            link.powerOn();
        }
        assertEquals(List.of(POWER_ON), roku.posts);
        assertEquals(List.of("unknown"), powers());
    }

    @Test(timeout = 20_000)
    public void aRokuThatStaysOffGetsOneKeyAndTheWaitEnds() throws Exception {
        family = family(100);
        mode("Ready");
        for (String answer : List.of("200 OK", "503 Busy")) {
            roku.status(POWER_ON, answer);
            roku.posts.clear();
            states.clear();
            try (TvLink link = open()) {
                link.powerOn();
                assertTrue(link.isOpen());
            }
            assertEquals(answer, List.of(POWER_ON), roku.posts);
            assertEquals(answer, List.of("off"), powers());
        }
    }

    @Test(timeout = 20_000)
    public void aLostAnswerIsUncertainAndTheKeyIsNotSentAgain() throws Exception {
        mode("Ready");
        roku.replies.put(POWER_ON, out -> {});
        TvLink link = open();
        assertEquals(TvError.UNCERTAIN, assertThrows(TvError.class, link::powerOn).code);
        assertFalse(link.isOpen());
        assertEquals(List.of(POWER_ON), roku.posts);
        assertEquals(1, ends.get());
    }

    /** "Unreachable" would make the key go a second time: see {@link TvLink}. */
    @Test(timeout = 20_000)
    public void aRokuThatStopsAnsweringAfterTheKeyIsNotAKeyThatWasNotSent() throws Exception {
        family = family(100);
        mode("Ready");
        roku.replies.put(POWER_ON, out -> {
            roku.replies.put(INFO, answer -> {});
            out.write(FakeRoku.answer("200 OK", ""));
        });
        try (TvLink link = open()) {
            link.powerOn();
        }
        assertEquals(List.of(POWER_ON), roku.posts);
    }

    /** The connection opens, and by then the time of the request is over. */
    @Test(timeout = 20_000)
    public void aKeyWhoseConnectionTookAllTheTimeIsNotSent() throws Exception {
        mode("Ready");
        AtomicLong now = new AtomicLong(1_000_000);
        TimeLeft left = new TimeLeft(now::get, now.get() + 1_000);
        try (TvLink link = open()) {
            AtomicInteger dials = new AtomicInteger();
            // The first one asks for the mode.
            whenDialing = () -> now.addAndGet(dials.incrementAndGet() == 2 ? 1_000 : 0);
            String code = assertThrows(TvError.class, () -> link.powerOn(left)).code;
            assertEquals(2, dials.get());
            assertEquals(List.of(), roku.posts);
            assertEquals(TvError.UNCERTAIN, code);
            assertTrue("the Roku did nothing wrong", link.isOpen());
        }
    }

    /** The wake packet left before this, so the end of the time does not say that nothing was sent. */
    @Test(timeout = 20_000)
    public void aTimeThatEndsWhileTheModeIsAskedIsUncertain() throws Exception {
        mode("Ready");
        AtomicLong now = new AtomicLong(1_000_000);
        TimeLeft left = new TimeLeft(now::get, now.get() + 1_000);
        TvLink link = open();
        roku.replies.put(INFO, out -> now.addAndGet(1_000));
        assertEquals(TvError.UNCERTAIN, assertThrows(TvError.class, () -> link.powerOn(left)).code);
        assertTrue(roku.posts.isEmpty());
    }

    /** The Roku has the key and does not answer: the connection closes with the request, and nobody knows what the key did. */
    @Test(timeout = 20_000)
    public void aCancelledKeyWithoutAnswerEndsAtOnceAndIsUncertain() throws Exception {
        mode("Ready");
        AtomicLong now = new AtomicLong(1_000_000);
        TimeLeft left = new TimeLeft(now::get, now.get() + 15_000);
        CountDownLatch release = new CountDownLatch(1);
        try (TvLink link = open()) {
            roku.replies.put(POWER_ON, out -> {
                CancelledWake.cancel(left);
                try {
                    release.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            });
            long started = System.nanoTime();
            assertEquals(TvError.UNCERTAIN, assertThrows(TvError.class, () -> link.powerOn(left)).code);
            long took = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
            assertTrue(took + " ms", took < 1_500);
        } finally {
            release.countDown();
        }
    }

    @Test
    public void aRokuThatStopsAcceptingAppsGetsNoKeyAndExplains() throws Exception {
        mode("Ready");
        TvLink link = open();
        roku.status(INFO, "403 Forbidden");
        assertEquals(TvError.NOT_PAIRED, assertThrows(TvError.class, link::powerOn).code);
        assertFalse(link.isOpen());
        assertEquals(1, helps.get());
        assertTrue(roku.posts.isEmpty());
    }

    @Test
    public void anAppThatOpensKeepsThePowerThatWasTold() throws Exception {
        mode("PowerOn");
        try (TvLink link = open()) {
            link.launchApp(RokuLink.APP_PREFIX + "12");
        }
        assertEquals(new TvState("on", RokuLink.APP_PREFIX + "12", null), states.get(states.size() - 1));
    }

    // --- the hardware address -----------------------------------------------------------------------

    @Test
    public void keepsTheAddressOfTheCardInUse() throws Exception {
        String both = "<wifi-mac>" + WIFI + "</wifi-mac><ethernet-mac>" + CABLE + "</ethernet-mac>";
        assertEquals(WIFI, mac(both));
        assertEquals(WIFI, mac(both + "<network-type>wifi</network-type>"));
        assertEquals(CABLE, mac(both + "<network-type>ethernet</network-type>"));
        assertEquals(CABLE, mac("<ethernet-mac>" + CABLE + "</ethernet-mac>"));
    }

    @Test
    public void whatIsNotTheAddressOfACardIsNotKept() throws Exception {
        assertNull(mac(""));
        for (String bad : List.of("", "none", "00:00:00:00:00:00", "FF-FF-FF-FF-FF-FF", WIFI + ":00")) {
            assertNull(bad, mac("<wifi-mac>" + bad + "</wifi-mac>"));
        }
    }

    @Test
    public void aRokuThatDoesNotWakeByTheWifiKeepsOnlyTheCable() throws Exception {
        String both = "<wifi-mac>" + WIFI + "</wifi-mac><ethernet-mac>" + CABLE + "</ethernet-mac>";
        String no = "<supports-wake-on-wlan>false</supports-wake-on-wlan>";
        assertNull(mac(both + no));
        assertEquals(CABLE, mac(both + no + "<network-type>ethernet</network-type>"));
        assertEquals(WIFI, mac(both + "<supports-wake-on-wlan>true</supports-wake-on-wlan>"));
    }

    @Test
    public void aTvPairedWithoutItsAddressLearnsItWhenItOpens() throws Exception {
        roku.info(FakeRoku.SERIAL, "<wifi-mac>" + WIFI + "</wifi-mac>");
        try (TvLink link = open()) {
            assertEquals(OLD.withMac(WIFI), link.tv());
        }
        roku.info(FakeRoku.SERIAL, "");
        PairedTv known = OLD.withMac(CABLE);
        try (TvLink link = family.open(known, new TvLink.Listener() {
            @Override
            public void onState(TvState state) {}

            @Override
            public void onClosed(TvError why) {}
        })) {
            assertEquals("an answer without one takes nothing away", known, link.tv());
        }
    }
}
