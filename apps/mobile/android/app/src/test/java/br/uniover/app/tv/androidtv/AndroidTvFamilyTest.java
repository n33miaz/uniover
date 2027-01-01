package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.adb.FakeAdbd;
import br.uniover.app.tv.core.CancelledWake;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvLook;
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
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;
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
            adbd.client(dialer, tvs, limits, now::get),
            now::get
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
    public void aPhoneThatIsNotPairedIsToldSoWhenTheTvInsists() {
        for (int refusal = 1; refusal < TvMemory.REFUSALS; refusal++) {
            assertEquals(TvError.UNREACHABLE, code(() -> family.open(tv.as("x"), listener)));
            assertEquals("too soon to count", TvError.UNREACHABLE, code(() -> family.open(tv.as("x"), listener)));
            now.addAndGet(TvMemory.REFUSAL_GAP_MS);
        }
        assertEquals(TvError.NOT_PAIRED, code(() -> family.open(tv.as("x"), listener)));
    }

    @Test
    public void aTvThatRefusesWhileItStartsIsStillPaired() throws Exception {
        PairedTv paired = pair(family);
        for (int start = 0; start < 2; start++) {
            tv.refusals.set(TvMemory.REFUSALS - 1);
            for (int refusal = 1; refusal < TvMemory.REFUSALS; refusal++) {
                assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
                now.addAndGet(TvMemory.REFUSAL_GAP_MS);
            }
            family.open(paired, listener).close();
        }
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

    /** The TV tells the counters with the field in focus; only a TV that does not gets the ones of its last edit. */
    @Test
    public void sendsTextWithTheCountersOfTheFieldInFocus() throws Exception {
        try (TvLink link = open()) {
            push(field(20, 5, 11, ""));
            push(field(22, 0, 12, ""));
            push("07aa010408071009");
            assertEquals(List.of(5, 12), countersOf(link, "Olá"));
            push(field(20, 6, 13, "Olá"));
            assertEquals(List.of(6, 13), countersOf(link, "Olá é"));
        }
    }

    private void push(String hex) throws Exception {
        tv.push(hex);
        tv.push("05420308ac02");
        assertEquals("pong:300", received());
    }

    /** What a TV says of a field: message 20 with the app in focus, or 22 when it opens the keyboard. */
    private static String field(int message, int imeCounter, int fieldCounter, String value) {
        Proto.Builder status = new Proto.Builder().number(1, fieldCounter).text(2, value);
        Proto.Builder part = new Proto.Builder();
        if (message == 20) {
            part.message(1, new Proto.Builder().number(1, imeCounter).text(12, "com.example.app"));
        }
        return ProtoTest.hex(new Proto.Builder().message(message, part.message(2, status)).framed());
    }

    private List<Integer> countersOf(TvLink link, String text) throws Exception {
        link.text(text);
        Proto.Message sent = RemoteMessagesTest.read(RemoteMessagesTest.sized(received())).message(21);
        return List.of(sent.number(1, 0), sent.number(2, 0));
    }

    @Test
    public void typesFastOnATvThatEchoesLate() throws Exception {
        try (TvLink link = open()) {
            push(field(20, 5, 11, ""));
            for (String text : new String[] { "o", "ol", "ola" }) {
                link.text(text);
                assertNotNull(received());
            }
            push(field(20, 6, 11, "o"));
            link.text("olas");
            assertEquals("5204082f1003", received());
            assertNull(tv.received.poll(50, TimeUnit.MILLISECONDS));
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

    /** The button is a toggle: a second press while the TV is still going off would turn it on again. */
    @Test
    public void doesNotRepeatThePowerButtonOnATvThatLeftWithoutTelling() throws Exception {
        tv.cutsOnPower = true;
        PairedTv paired = pair(family);
        try (TvLink link = family.open(paired, listener)) {
            assertEquals("sent", link.powerOff());
        }
        try (TvLink link = family.open(paired, listener)) {
            assertEquals("sent", link.powerOff());
            assertEquals(1, presses());
            now.addAndGet(TvMemory.POWER_REPEAT_MS);
            assertEquals("sent", link.powerOff());
            assertEquals(1, presses());
        }
    }

    /** The presses of the button since the last call. */
    private int presses() throws Exception {
        int presses = 0;
        for (String one = tv.received.poll(1, TimeUnit.SECONDS); one != null; ) {
            presses += "5204081a1003".equals(one) ? 1 : 0;
            one = tv.received.poll(200, TimeUnit.MILLISECONDS);
        }
        return presses;
    }

    @Test
    public void givesUpOnATvThatAcceptsAndSaysNothing() throws Exception {
        limits.connectMs = 300;
        PairedTv paired = pair(family);
        tv.silent = true;
        assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
    }

    /** Only a certificate that the TV refuses counts, so a TV that starts or has a bad network keeps its pairing. */
    @Test
    public void silentOpeningsNeverAskForAPairing() throws Exception {
        limits.connectMs = 300;
        PairedTv paired = pair(family);
        tv.silent = true;
        for (int i = 0; i <= TvMemory.REFUSALS; i++) {
            assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener)));
            now.addAndGet(TvMemory.REFUSAL_GAP_MS);
        }
        tv.silent = false;
        limits.connectMs = 5_000;
        family.open(paired, listener).close();
    }

    @Test
    public void aSilentTvIsALostConnection() throws Exception {
        limits.silenceMs = 200;
        TvLink link = open();
        assertEquals("closed", listener.closed.poll(5, TimeUnit.SECONDS));
        assertFalse(link.isOpen());
    }

    /** A TV pings only while no command arrives, so the silence counts from what the phone sent last too. */
    @Test
    public void aTvBusyWithKeysIsNotSilent() throws Exception {
        limits.silenceMs = 500;
        TvLink link = open();
        for (int i = 0; i < 12; i++) {
            Thread.sleep(100);
            link.key("DOWN", TvLink.Direction.SHORT);
        }
        assertTrue(link.isOpen());
        assertTrue(listener.closed.isEmpty());
        assertEquals("closed", listener.closed.poll(5, TimeUnit.SECONDS));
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
    public void readsTheLevelThatABurstOfKeysLeaves() throws Exception {
        PairedTv paired = allowed();
        adbd.answers.put(VOLUME, "volume is 3 in range [0..10]");
        try (TvLink link = family.open(paired, listener)) {
            assertEquals(new TvState("on", null, null), listener.states.poll(5, TimeUnit.SECONDS));
            assertEquals(new TvState("on", null, 30), listener.states.poll(5, TimeUnit.SECONDS));
            adbd.answers.put(VOLUME, "volume is 4 in range [0..10]");
            long pressed = System.nanoTime();
            link.key("VOLUME_UP", TvLink.Direction.SHORT);
            Thread.sleep(400);
            link.key("VOLUME_UP", TvLink.Direction.SHORT);
            assertEquals(new TvState("on", null, 40), listener.states.poll(5, TimeUnit.SECONDS));
            assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - pressed) < 1_500);
            adbd.answers.put(VOLUME, "volume is 5 in range [0..10]");
            assertEquals(new TvState("on", null, 50), listener.states.poll(5, TimeUnit.SECONDS));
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
            tv.push("0c92030908011a015030643817");
            assertEquals(new TvState("on", null, 23), listener.states.poll(5, TimeUnit.SECONDS));
            Thread.sleep(700);
            assertEquals(List.of(), adbd.commands);
        }
    }

    @Test
    public void asksATvThatTellsItsVolumeOnlyWhenTheSessionOpens() throws Exception {
        limits.volumeWaitMs = 300;
        PairedTv paired = allowed();
        adbd.answers.put(VOLUME, "volume is 3 in range [0..10]");
        try (TvLink link = family.open(paired, listener)) {
            assertEquals(new TvState("on", null, null), listener.states.poll(5, TimeUnit.SECONDS));
            tv.push("0c92030908011a015030643816");
            assertEquals(new TvState("on", null, 22), listener.states.poll(5, TimeUnit.SECONDS));
            link.key("VOLUME_UP", TvLink.Direction.SHORT);
            assertEquals(new TvState("on", null, 30), listener.states.poll(5, TimeUnit.SECONDS));
        }
    }

    @Test
    public void aCertificateWithoutTheNameOfTheTvDoesNotNameIt() throws Exception {
        assertEquals(List.of("", "02:00:5E:00:00:01"), about("atvremote/02:00:5E:00:00:01"));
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

    // --- the power, asked beside the session --------------------------------------------------------

    @Test
    public void aShortSessionTellsThePowerAndPressesNothing() throws Exception {
        PairedTv paired = pair(family);
        assertFalse("an open session tells it", family.asksPower());
        assertEquals(TvLook.ON, family.look(paired));
        tv.on = false;
        assertEquals(TvLook.STANDBY, family.look(paired));
        assertTrue(received().startsWith("pair:"));
        for (int look = 0; look < 2; look++) {
            assertTrue(received().startsWith("configure:"));
            assertTrue(received().startsWith("active:"));
        }
        assertTrue(tv.received.isEmpty());
    }

    @Test
    public void aTvThatTakesTheConnectionAndDoesNotTellOnlyAnswers() throws Exception {
        PairedTv paired = pair(family);
        limits.connectMs = 200;
        tv.silent = true;
        assertEquals(TvLook.ANSWERS, family.look(paired));
    }

    @Test
    public void aStoppedServiceAnswersAndIsNotStartedByAQuestion() throws Exception {
        PairedTv paired = pair(family);
        tv.stopService();
        limits.restartMs = 0;
        assertEquals(TvLook.ANSWERS, family.look(paired));
    }

    @Test
    public void aTvThatRefusesThePhoneAnswersAndAnotherTvSaysNothing() throws Exception {
        assertEquals("not paired", TvLook.ANSWERS, family.look(tv.as("x")));
        PairedTv paired = pair(family);
        assertEquals(TvLook.NOTHING, family.look(paired.with(PairedTv.CERTIFICATE, "another")));
        assertEquals(TvLook.NOTHING, family.look(paired.without(PairedTv.CERTIFICATE)));
    }

    @Test
    public void nobodyAtTheAddressIsSilence() throws Exception {
        // The rule of these tests refuses it, so a connection to it ends as one that nobody answered.
        assertEquals(TvLook.SILENT, family.look(pair(family).withAddress("192.0.2.9")));
    }

    // --- the end of the time --------------------------------------------------------------------------

    private static TimeLeft real(long ms) {
        LongSupplier clock = () -> TimeUnit.NANOSECONDS.toMillis(System.nanoTime());
        return new TimeLeft(clock, clock.getAsLong() + ms);
    }

    /** What {@code work} ends with: {@code ok} or the code of the error. */
    private static CompletableFuture<String> aside(ThrowingRunnable work) {
        return CompletableFuture.supplyAsync(() -> {
            try {
                work.run();
                return "ok";
            } catch (TvError e) {
                return e.code;
            } catch (Throwable e) {
                return e.toString();
            }
        });
    }

    private static boolean restarting() {
        return Thread.getAllStackTraces().keySet().stream().anyMatch(thread -> thread.getName().equals("tv-restart"));
    }

    @Test(timeout = 30_000)
    public void aRestartBehindTheDebuggingPortLeavesNoThread() throws Exception {
        limits.restartMs = 100;
        PairedTv paired = allowed();
        CountDownLatch running = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        adbd.effects.put(VOLUME, () -> {
            running.countDown();
            try {
                release.await(4, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        TvLink link = family.open(paired, listener);
        CompletableFuture<String> volume = aside(() -> link.key("VOLUME_UP", TvLink.Direction.SHORT));
        assertEquals("ok", volume.get(5, TimeUnit.SECONDS));
        assertTrue(running.await(5, TimeUnit.SECONDS));
        tv.stopService();
        try {
            assertEquals(TvError.UNREACHABLE, code(() -> family.open(paired, listener, real(400))));
            assertFalse("the restart outlived the opening", restarting());
        } finally {
            release.countDown();
        }
    }

    /** Each write tells {@code writing} and waits for {@code release}. */
    private static void holdWrites(RemoteLink remote, CountDownLatch writing, CountDownLatch release) {
        OutputStream real = remote.out;
        remote.out = new OutputStream() {
            @Override
            public void write(int part) throws IOException {
                real.write(part);
            }

            @Override
            public void write(byte[] bytes, int from, int count) throws IOException {
                writing.countDown();
                try {
                    release.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    throw new IOException("interrupted");
                }
                real.write(bytes, from, count);
            }
        };
    }

    /** A key that the connection holds: the button that waits behind it must not leave after its time. */
    @Test(timeout = 30_000)
    public void theButtonBehindAnotherWriteIsNotPressedAfterTheTime() throws Exception {
        tv.on = false;
        TvLink link = open();
        CountDownLatch writing = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        holdWrites((RemoteLink) link, writing, release);
        CompletableFuture<String> held = aside(() -> link.key("OK", TvLink.Direction.SHORT));
        assertTrue(writing.await(5, TimeUnit.SECONDS));
        CompletableFuture<String> button = aside(() -> link.powerOn(real(300)));
        Thread.sleep(1_500);
        boolean ended = button.isDone();
        release.countDown();
        assertEquals("ok", held.get(5, TimeUnit.SECONDS));
        String outcome = button.get(5, TimeUnit.SECONDS);
        assertEquals("no late button", 0, presses());
        assertTrue("the wait ended with the time", ended);
        assertEquals(TvError.UNCERTAIN, outcome);
        assertTrue("the connection still serves", link.isOpen());
        link.powerOn(real(5_000));
        assertEquals("nothing was pressed before", 1, presses());
        link.close();
    }

    /** The TV stops taking what the phone writes, and the button is already on its way. */
    @Test(timeout = 30_000)
    public void aButtonStillLeavingAtTheEndClosesTheConnectionAndIsUncertain() throws Exception {
        tv.on = false;
        TvLink link = open();
        RemoteLink remote = (RemoteLink) link;
        OutputStream real = remote.out;
        byte[] other = RemoteMessages.key(RemoteKeys.code("OK"), TvLink.Direction.SHORT).framed();
        remote.out = new OutputStream() {
            @Override
            public void write(int part) throws IOException {
                real.write(part);
            }

            @Override
            public void write(byte[] bytes, int from, int count) throws IOException {
                // It ends only when the connection does.
                for (int i = 0; i < 100; i++) {
                    real.write(other);
                    try {
                        Thread.sleep(20);
                    } catch (InterruptedException e) {
                        throw new IOException("interrupted");
                    }
                }
            }
        };
        assertEquals(TvError.UNCERTAIN, code(() -> link.powerOn(real(300))));
        assertFalse(link.isOpen());
    }

    /** There is plenty of time: only the cancellation ends the wait for the connection. */
    @Test(timeout = 30_000)
    public void aCancelledButtonBehindAnotherWriteEndsAtOnceAndIsNotPressed() throws Exception {
        tv.on = false;
        TvLink link = open();
        CountDownLatch writing = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        holdWrites((RemoteLink) link, writing, release);
        CompletableFuture<String> held = aside(() -> link.key("OK", TvLink.Direction.SHORT));
        assertTrue(writing.await(5, TimeUnit.SECONDS));
        TimeLeft left = real(20_000);
        CompletableFuture<String> button = aside(() -> link.powerOn(left));
        Thread.sleep(300);
        assertFalse("it waits", button.isDone());
        CancelledWake.cancel(left);
        try {
            assertEquals(TvError.UNCERTAIN, button.get(2, TimeUnit.SECONDS));
        } finally {
            release.countDown();
        }
        assertEquals("ok", held.get(5, TimeUnit.SECONDS));
        assertEquals("no late button", 0, presses());
        assertTrue("the connection still serves", link.isOpen());
        link.close();
    }
}
