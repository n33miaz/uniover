package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.adb.FakeAdbd;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvQuestion;
import br.uniover.app.tv.core.TvState;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;
import org.junit.rules.TemporaryFolder;

/** Every connection goes to a fake TV on loopback, which only the rule injected here accepts. */
public class AndroidTvFamilyTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final TvLimits limits = new TvLimits();
    private final Listener listener = new Listener();
    private final MemoryVault vault = new MemoryVault();
    private final AtomicLong now = new AtomicLong(1_000_000);
    private FakeAndroidTv tv;
    private FakeAdbd adbd;
    private PairedTvs tvs;
    private AndroidTvFamily family;

    private static final class Listener implements TvLink.Listener {

        final BlockingQueue<TvState> states = new LinkedBlockingQueue<>();
        final BlockingQueue<String> closed = new LinkedBlockingQueue<>();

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
        tv = new FakeAndroidTv();
        adbd = new FakeAdbd();
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), vault);
        family = family("identity");
    }

    @After
    public void tearDown() throws Exception {
        tv.close();
        adbd.close();
    }

    private AndroidTvFamily family(String identityFile) {
        return family(identityFile, tv.ports());
    }

    private AndroidTvFamily family(String identityFile, Ports ports) {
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
        return new AndroidTvFamily(
            dialer,
            new WrappedIdentity(new File(folder.getRoot(), identityFile), vault),
            (type, search) -> {},
            limits,
            ports,
            adbd.client(dialer, tvs, limits, now::get)
        );
    }

    private static String code(ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    private String received() throws Exception {
        return tv.received.poll(5, TimeUnit.SECONDS);
    }

    private PairedTv pair(AndroidTvFamily with) throws Exception {
        try (TvPairing pairing = with.pair(InetAddress.getLoopbackAddress())) {
            assertEquals(TvPairing.Method.CODE, pairing.method());
            PairedTv accepted = pairing.finish(tv.codes.poll(5, TimeUnit.SECONDS));
            return new PairedTv("tv", "android", accepted.name(), accepted.address(), accepted.mac(), accepted.data());
        }
    }

    private TvLink open() throws Exception {
        PairedTv paired = pair(family);
        TvLink link = family.open(paired, listener);
        assertEquals("pair:UniOver Phone", received());
        assertEquals("configure:615", received());
        assertEquals("active:615", received());
        return link;
    }

    @Test
    public void pairsWithTheCodeOfTheScreen() throws Exception {
        PairedTv paired = pair(family);
        assertEquals("TV de Teste", paired.name());
        assertEquals("02:00:5E:10:20:30", paired.mac());
        assertEquals(1, tv.paired.size());
    }

    @Test
    public void twoPhonesSeeTheSameIdentityInATv() throws Exception {
        String identity = family.identity(pair(family));
        assertEquals(64, identity.length());
        assertEquals(identity, family.identity(pair(family("another-phone"))));
        assertEquals(2, tv.paired.size());
        assertNull(family.identity(new PairedTv("tv", "android", null, "127.0.0.1", null, Map.of())));
    }

    @Test
    public void aWrongCodeIsRefusedHereAndByTheTv() throws Exception {
        try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
            String right = tv.codes.poll(5, TimeUnit.SECONDS);
            int first = Integer.parseInt(right.substring(0, 2), 16);
            String wrong = String.format("%02X", first ^ 1) + right.substring(2);
            assertEquals(TvError.WRONG_CODE, code(() -> pairing.finish(wrong)));
        }
        assertTrue(tv.paired.isEmpty());
    }

    @Test
    public void closingThePairingEndsIt() throws Exception {
        TvPairing pairing = family.pair(InetAddress.getLoopbackAddress());
        String right = tv.codes.poll(5, TimeUnit.SECONDS);
        pairing.close();
        assertEquals(TvError.PAIR_CLOSED, code(() -> pairing.finish(right)));
        assertTrue(tv.paired.isEmpty());
    }

    /** Each byte comes well before the silence limit, and the answers are right: only the time in all ends it. */
    @Test
    public void aSlowTvCannotHoldThePairingOpen() throws Exception {
        limits.exchangeMs = 1_000;
        tv.byteGapMs = 100;
        assertEquals(TvError.UNREACHABLE, code(() -> family.pair(InetAddress.getLoopbackAddress())));
    }

    @Test
    public void aSlowTvCannotHoldTheEndOfThePairing() throws Exception {
        try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
            String right = tv.codes.poll(5, TimeUnit.SECONDS);
            limits.exchangeMs = 500;
            tv.byteGapMs = 200;
            assertEquals(TvError.PAIR_CLOSED, code(() -> pairing.finish(right)));
        }
    }

    @Test
    public void aSlowTvCannotHoldTheHandshake() {
        limits.exchangeMs = 500;
        tv.handshakeDelayMs = 2_000;
        assertEquals(TvError.UNREACHABLE, code(() -> family.pair(InetAddress.getLoopbackAddress())));
    }

    @Test
    public void opensAgainWithTheSameIdentityAfterTheAppRestarts() throws Exception {
        PairedTv paired = pair(family);
        try (TvLink link = family("identity").open(paired, listener)) {
            assertTrue(link.isOpen());
        }
        assertEquals(1, tv.paired.size());
    }

    @Test
    public void twoPhonesStayConnectedAtOnce() throws Exception {
        AndroidTvFamily other = family("other");
        PairedTv mine = pair(family);
        PairedTv theirs = pair(other);
        assertEquals(2, tv.paired.size());
        try (TvLink one = family.open(mine, listener); TvLink two = other.open(theirs, new Listener())) {
            one.key("OK", TvLink.Direction.SHORT);
            two.key("HOME", TvLink.Direction.SHORT);
            assertTrue(one.isOpen());
            assertTrue(two.isOpen());
        }
    }

    @Test
    public void aPhoneThatIsNotPairedIsToldSo() {
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv.as("x"), listener)));
    }

    @Test
    public void refusesAnotherCertificateAtTheSameAddress() throws Exception {
        PairedTv paired = pair(family);
        PairedTv known;
        try (TvLink link = family.open(paired, listener)) {
            known = link.tv();
        }
        assertEquals(64, known.data().get(PairedTv.CERTIFICATE).length());
        family.open(known, listener).close();

        try (FakeAndroidTv another = new FakeAndroidTv()) {
            another.paired.addAll(tv.paired);
            FakeAndroidTv first = tv;
            tv = another;
            assertEquals(TvError.NOT_PAIRED, code(() -> family("identity").open(known, listener)));
            assertTrue(another.sessions.isEmpty());
            assertTrue(another.received.isEmpty());
            tv = first;
        }
    }

    @Test
    public void theFirstSessionMustShowTheCertificateOfThePairing() throws Exception {
        PairedTv paired = pair(family);
        try (FakeAndroidTv another = new FakeAndroidTv()) {
            another.paired.addAll(tv.paired);
            Ports diverted = new Ports(another.ports().remote(), tv.ports().pairing());
            assertEquals(TvError.NOT_PAIRED, code(() -> family("identity", diverted).open(paired, listener)));
            assertTrue(another.received.isEmpty());
        }
        family.open(paired, listener).close();
    }

    @Test
    public void aTvKeptWithoutItsCertificateIsPairedAgain() throws Exception {
        PairedTv paired = pair(family);
        PairedTv unknown = new PairedTv("tv", "android", "TV", paired.address(), null, Map.of());
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(unknown, listener)));
        assertTrue(tv.sessions.isEmpty());
    }

    @Test
    public void answersThePing() throws Exception {
        try (TvLink link = open()) {
            tv.push("05420308ac02");
            assertEquals("pong:300", received());
        }
    }

    @Test
    public void sendsKeysTextAndLinksAsTheAgentDoes() throws Exception {
        try (TvLink link = open()) {
            link.key("OK", TvLink.Direction.SHORT);
            assertEquals("520408171003", received());
            link.text("a");
            assertEquals("5204081d1003", received());
            link.text("");
            assertEquals("520408431003", received());
            tv.push("07aa010408071009");
            tv.push("05420308ac02");
            assertEquals("pong:300", received());
            link.text("Olá");
            assertEquals("aa0114080710091a0e0801120a080210021a044f6cc3a1", received());
            link.launch("https://example.com/a");
            assertEquals("d205170a1568747470733a2f2f6578616d706c652e636f6d2f61", received());
        }
    }

    @Test
    public void tellsWhatTheTvPushes() throws Exception {
        try (TvLink link = open()) {
            assertEquals(new TvState("on", null, null), listener.states.poll(5, TimeUnit.SECONDS));
            tv.push("0c92030908011a015030643816");
            assertEquals(new TvState("on", null, 22), listener.states.poll(5, TimeUnit.SECONDS));
            tv.push("18a201150a130803620f636f6d2e6578616d706c652e617070");
            assertEquals(new TvState("on", "com.example.app", 22), listener.states.poll(5, TimeUnit.SECONDS));
        }
    }

    @Test
    public void cutsALongAppName() throws Exception {
        try (TvLink link = open()) {
            assertEquals(new TvState("on", null, null), listener.states.poll(5, TimeUnit.SECONDS));
            Proto.Builder app = new Proto.Builder().text(12, "a".repeat(5_000));
            Proto.Builder message = new Proto.Builder().message(20, new Proto.Builder().message(1, app));
            tv.push(ProtoTest.hex(message.framed()));
            assertEquals(new TvState("on", "a".repeat(255), null), listener.states.poll(5, TimeUnit.SECONDS));
        }
    }

    @Test
    public void aConnectionCutBeforeTheKeySendsNothing() throws Exception {
        TvLink link = open();
        tv.cut();
        assertEquals("closed", listener.closed.poll(5, TimeUnit.SECONDS));
        assertFalse(link.isOpen());
        assertEquals(TvError.UNREACHABLE, code(() -> link.key("OK", TvLink.Direction.SHORT)));
        assertNull(tv.received.poll(50, TimeUnit.MILLISECONDS));
    }

    @Test
    public void aConnectionCutAfterTheFirstByteIsUncertain() throws Exception {
        TvLink link = open();
        ((RemoteLink) link).out = new OutputStream() {
            @Override
            public void write(int part) throws IOException {
                throw new IOException("cut");
            }
        };
        assertEquals(TvError.UNCERTAIN, code(() -> link.key("OK", TvLink.Direction.SHORT)));
        assertFalse(link.isOpen());
    }

    @Test
    public void powersOffOnceAndNotWhenItIsOff() throws Exception {
        try (TvLink link = open()) {
            assertEquals("off", link.powerOff());
            assertEquals("5204081a1003", received());
            assertEquals("already_off", link.powerOff());
            assertNull(tv.received.poll(50, TimeUnit.MILLISECONDS));
        }
    }

    @Test
    public void givesUpOnATvThatAcceptsAndSaysNothing() throws Exception {
        limits.connectMs = 300;
        PairedTv paired = pair(family);
        tv.silent = true;
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
    }

    @Test
    public void aSilentTvIsALostConnection() throws Exception {
        limits.silenceMs = 200;
        TvLink link = open();
        assertEquals("closed", listener.closed.poll(5, TimeUnit.SECONDS));
        assertFalse(link.isOpen());
    }

    @Test
    public void whatThePortIsNotAllowedToReachIsUnreachable() {
        PairedTv outside = new PairedTv("x", "android", "TV", "192.168.40.50", null, Map.of(PairedTv.CERTIFICATE, "ab12"));
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(outside, listener)));
    }

    // --- with the debugging port ------------------------------------------------------------------

    private static final String START_SERVICE =
        "am start-foreground-service -a com.android.athome.START_SERVICE " +
        "-n com.google.android.tv.remote.service/.RemoteService";
    private static final String VOLUME = "cmd media_session volume --stream 3 --get";

    /** A paired TV that accepted this phone by its debugging port too. */
    private PairedTv allowed() throws Exception {
        tvs.put(pair(family));
        try (TvLink link = family.open(tvs.get("tv"), new Listener())) {
            link.askAdb(new TvQuestion(() -> {}));
        }
        assertEquals("granted", family.adb(tvs.get("tv")));
        adbd.commands.clear();
        return tvs.get("tv");
    }

    @Test
    public void theAppsOfATvNeedItsPermission() throws Exception {
        tvs.put(pair(family));
        assertEquals("missing", family.adb(tvs.get("tv")));
        try (TvLink link = family.open(tvs.get("tv"), listener)) {
            assertEquals(TvError.ADB_UNAUTHORIZED, code(link::apps));
            assertEquals(TvError.ADB_UNAUTHORIZED, code(() -> link.openSettings("WIFI")));
            assertTrue(link.isOpen());
        }
        assertEquals(0, adbd.connections.get());
    }

    @Test
    public void startsTheStoppedServiceAndOpensTheSession() throws Exception {
        limits.restartProbeMs = 20;
        PairedTv paired = allowed();
        tv.stopService();
        adbd.effects.put(START_SERVICE, tv::startService);
        try (TvLink link = family.open(paired, listener)) {
            assertTrue(link.isOpen());
        }
        assertEquals(1, adbd.commands.stream().filter(START_SERVICE::equals).count());

        tv.stopService();
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        assertEquals("a second refusal waits", 1, adbd.commands.stream().filter(START_SERVICE::equals).count());
        now.addAndGet(limits.restartRestMs[0]);
        family.open(paired, listener).close();
    }

    @Test
    public void aServiceThatDoesNotComeBackEndsInTime() throws Exception {
        limits.restartProbeMs = 20;
        limits.restartMs = 300;
        PairedTv paired = allowed();
        tv.stopService();
        long started = System.nanoTime();
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) < 5_000);
    }

    @Test
    public void withoutThePermissionAStoppedServiceIsLeftAlone() throws Exception {
        PairedTv paired = pair(family);
        tvs.put(paired);
        tv.stopService();
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        assertEquals(0, adbd.connections.get());
    }

    @Test
    public void anotherDeviceAtTheAddressIsNotStarted() throws Exception {
        PairedTv paired = allowed();
        adbd.answers.put(FakeAdbd.SERIAL_COMMAND, "OTHER00001");
        tv.stopService();
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        assertEquals(List.of(), adbd.ran());
    }

    /** Only a refused port says that the service stopped: a TV that answers otherwise is not touched. */
    @Test
    public void aTvThatAnswersTheRemotePortIsNotStarted() throws Exception {
        limits.connectMs = 300;
        PairedTv paired = allowed();
        tv.silent = true;
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
        assertEquals(List.of(), adbd.ran());
    }

    @Test
    public void readsTheVolumeOfATvThatDoesNotPushIt() throws Exception {
        limits.volumeWaitMs = 20;
        PairedTv paired = allowed();
        adbd.answers.put(VOLUME, "volume is 3 in range [0..10]");
        try (TvLink link = family.open(paired, listener)) {
            assertEquals(new TvState("on", null, null), listener.states.poll(5, TimeUnit.SECONDS));
            assertEquals(new TvState("on", null, 30), listener.states.poll(5, TimeUnit.SECONDS));
            adbd.answers.put(VOLUME, "volume is 4 in range [0..10]");
            link.key("VOLUME_UP", TvLink.Direction.SHORT);
            assertEquals(new TvState("on", null, 40), listener.states.poll(5, TimeUnit.SECONDS));
        }
    }

    @Test
    public void doesNotAskATvThatPushesItsVolume() throws Exception {
        limits.volumeWaitMs = 500;
        PairedTv paired = allowed();
        try (TvLink link = family.open(paired, listener)) {
            tv.push("0c92030908011a015030643816");
            assertEquals(new TvState("on", null, null), listener.states.poll(5, TimeUnit.SECONDS));
            assertEquals(new TvState("on", null, 22), listener.states.poll(5, TimeUnit.SECONDS));
            link.key("VOLUME_UP", TvLink.Direction.SHORT);
            Thread.sleep(700);
            assertEquals(List.of(), adbd.commands);
        }
    }

    @Test
    public void readsTheNameAndTheHardwareAddressOfTheCertificate() throws Exception {
        assertEquals(List.of("Caixa", "02:00:5E:00:00:01"), about("atvremote/a/b/Caixa/02:00:5E:00:00:01"));
        assertEquals(List.of("", ""), about("outra coisa"));
        assertNotEquals("", about("atvremote/a/b/Caixa/sem endereco").get(0));
    }

    @Test
    public void readsACertificateWithAHugeName() throws Exception {
        String name = "a".repeat(5_000);
        assertEquals(List.of(name, "02:00:5E:00:00:01"), about("atvremote/a/b/" + name + "/02:00:5E:00:00:01"));
    }

    private static List<String> about(String commonName) throws Exception {
        TvCertificate about = TvCertificate.of(FakeAndroidTv.newIdentity(commonName).certificate());
        return List.of(about.name() == null ? "" : about.name(), about.mac() == null ? "" : about.mac());
    }
}
