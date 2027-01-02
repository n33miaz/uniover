package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class TvSessionsTest {

    private static final String ACCOUNT = "0199aaaa-0000-7000-8000-000000000001";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final FakeFamily family = new FakeFamily();
    private final TvLimits limits = new TvLimits();
    private final List<String> events = Collections.synchronizedList(new ArrayList<>());
    /** The TVs the page was told while the search was running. */
    private final BlockingQueue<FoundTv> toldTvs = new LinkedBlockingQueue<>();
    /** The last state the page was told. */
    private volatile TvStatus told;
    private LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
    private final NetworkAccess phone = new NetworkAccess() {
        @Override
        public LocalNetwork current() {
            return network;
        }

        @Override
        public NetworkAccess snapshot() {
            return network == null ? null : this;
        }

        @Override
        public void bind(Socket socket) {}

        @Override
        public void bind(DatagramSocket socket) {}
    };
    private PairedTvs tvs;
    private TvSessions sessions;

    @Before
    public void setUp() {
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        limits.wakePorts = new int[0];
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            phone,
            address -> AddressRules.allows(address, network),
            limits,
            now::get,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {
                    told = status;
                    events.add("state:" + status.reachable + ":" + status.needsPairing);
                }

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {
                    events.add("pairing:" + phase + ":" + error);
                }

                @Override
                public void found(FoundTv tv) {
                    toldTvs.add(tv);
                }
            }
        );
    }

    @After
    public void tearDown() {
        sessions.close();
    }

    private static <T> T ok(CompletableFuture<T> answer) throws Exception {
        return answer.get(5, TimeUnit.SECONDS);
    }

    private static String code(CompletableFuture<?> answer) throws Exception {
        try {
            answer.get(5, TimeUnit.SECONDS);
            return "ok";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private static void until(BooleanSupplier done) throws Exception {
        for (int i = 0; i < 500 && !done.getAsBoolean(); i++) {
            Thread.sleep(10);
        }
        assertTrue(done.getAsBoolean());
    }

    private String found() throws Exception {
        List<FoundTv> list = ok(sessions.discover(null));
        assertEquals(1, list.size());
        now.addAndGet(limits.searchGapMs);
        return list.get(0).id();
    }

    private String paired() throws Exception {
        String id = found();
        assertEquals(TvPairing.Method.CODE, ok(sessions.pairStart(id)));
        return ok(sessions.pairFinish(id, "A3F09C")).id();
    }

    /** A paired TV with its session open. */
    private String connected() throws Exception {
        String tv = paired();
        assertTrue(ok(sessions.wake(tv, false)).reachable);
        return tv;
    }

    private FakeFamily.FakeLink link() {
        return family.links.get(family.links.size() - 1);
    }

    private CompletableFuture<Void> key(String tv, String key) {
        return sessions.key(tv, key, TvLink.Direction.SHORT, limits.keyMaxAgeMs);
    }

    @Test
    public void findsEachTvOnceAndLeavesForbiddenAddressesOut() throws Exception {
        List<FoundTv> list = ok(sessions.discover(null));
        assertEquals(1, list.size());
        assertEquals("Sala", list.get(0).name());
        assertFalse(list.toString().contains("192.168"));
    }

    @Test
    public void searchesOneAtATimeWithAPauseBetweenSearches() throws Exception {
        family.gate = new CountDownLatch(1);
        CompletableFuture<List<FoundTv>> first = sessions.discover(null);
        assertEquals(TvError.BUSY, code(sessions.discover(null)));
        family.gate.countDown();
        ok(first);
        assertEquals(TvError.RATE_LIMITED, code(sessions.discover(null)));
        now.addAndGet(limits.searchGapMs - 1);
        assertEquals(TvError.RATE_LIMITED, code(sessions.discover(null)));
        now.addAndGet(1);
        assertEquals("ok", code(sessions.discover(null)));
    }

    private FoundTv nextTold() throws Exception {
        FoundTv tv = toldTvs.poll(5, TimeUnit.SECONDS);
        assertNotNull("no TV was told", tv);
        return tv;
    }

    @Test
    public void aTvIsToldBeforeTheSearchEndsWithTheIdItHasInTheAnswer() throws Exception {
        CountDownLatch rest = new CountDownLatch(1);
        family.then = search -> {
            FakeFamily.await(rest, search);
            search.found("Quarto", AddressRulesTest.ip("192.168.40.51"));
        };
        CompletableFuture<List<FoundTv>> search = sessions.discover(null);
        FoundTv first = nextTold();
        assertEquals("Sala", first.name());
        assertFalse(search.isDone());
        rest.countDown();
        List<FoundTv> all = ok(search);
        assertEquals(2, all.size());
        assertEquals(first, all.get(0));
        assertTrue("each TV is told once", toldTvs.size() <= 1);
    }

    @Test
    public void aNameThatComesLaterRepeatsTheEventWithTheSameId() throws Exception {
        CountDownLatch named = new CountDownLatch(1);
        InetAddress late = AddressRulesTest.ip("192.168.40.51");
        family.then = search -> {
            search.found(null, late);
            FakeFamily.await(named, search);
            search.found("Quarto", late);
            search.found("Quarto", late);
        };
        CompletableFuture<List<FoundTv>> search = sessions.discover(null);
        // Each TV is recognized on a thread of its own, so the two may be told in any order.
        FoundTv one = nextTold();
        FoundTv other = nextTold();
        FoundTv nameless = one.name() == null ? one : other;
        assertNull(nameless.name());
        named.countDown();
        assertEquals(new FoundTv(nameless.id(), "android", "Quarto"), nextTold());
        assertTrue(ok(search).contains(new FoundTv(nameless.id(), "android", "Quarto")));
        assertTrue(toldTvs.isEmpty());
    }

    @Test
    public void pairingATvTheSearchToldEndsTheSearch() throws Exception {
        family.then = search -> FakeFamily.await(new CountDownLatch(1), search);
        CompletableFuture<List<FoundTv>> search = sessions.discover(null);
        FoundTv tv = nextTold();
        assertFalse(search.isDone());
        assertEquals(TvPairing.Method.CODE, ok(sessions.pairStart(tv.id())));
        assertEquals(List.of(tv), ok(search));
        assertEquals("ok", code(sessions.pairFinish(tv.id(), "A3F09C")));
    }

    @Test
    public void aPageThatLeavesIsToldNoMoreTvs() throws Exception {
        CountDownLatch left = new CountDownLatch(1);
        CountDownLatch over = new CountDownLatch(1);
        family.then = search -> {
            try {
                left.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            search.found("Quarto", AddressRulesTest.ip("192.168.40.51"));
            over.countDown();
        };
        CompletableFuture<List<FoundTv>> search = sessions.discover(null);
        nextTold();
        sessions.cancelPending();
        left.countDown();
        assertTrue(over.await(5, TimeUnit.SECONDS));
        assertEquals(TvError.CANCELLED, code(search));
        assertTrue(toldTvs.isEmpty());
    }

    @Test(timeout = 60_000)
    public void theLastAddressOfASilentNetworkIsToldBeforeTheSearchEnds() throws Exception {
        String last = "192.168.40.254";
        family.address = "8.8.8.8";
        try (FakeLan lan = new FakeLan(at -> at.equals(last) ? FakeLan.Answer.ACCEPT : FakeLan.Answer.SILENCE)) {
            Dialer dialer = new Dialer(phone, address -> AddressRules.allows(address, network));
            family.then = search -> PortSweep.run(dialer, 6466, limits, search);
            CompletableFuture<List<FoundTv>> search = sessions.discover(null);
            FoundTv tv = toldTvs.poll(limits.searchMs, TimeUnit.MILLISECONDS);
            assertNotNull(tv);
            assertFalse(search.isDone());
            assertEquals(TvPairing.Method.CODE, ok(sessions.pairStart(tv.id())));
            assertEquals(List.of(tv), ok(search));
        }
    }

    @Test
    public void refusesASearchWithoutANetworkAndAFamilyThatIsNotOffered() throws Exception {
        assertEquals(TvError.UNSUPPORTED, code(sessions.discover("roku")));
        network = null;
        assertEquals(TvError.NO_NETWORK, code(sessions.discover(null)));
    }

    @Test
    public void aFoundTvExpires() throws Exception {
        String id = found();
        now.addAndGet(limits.foundTtlMs + 1);
        assertEquals(TvError.NOT_FOUND, code(sessions.pairStart(id)));
        assertEquals(TvError.NOT_FOUND, code(sessions.pairStart("nada")));
    }

    @Test
    public void pairsByCodeAndRemembersTheCertificateOfTheFirstSession() throws Exception {
        String tv = paired();
        assertEquals("c1", tvs.get(tv).data().get(PairedTv.CERTIFICATE));
        assertEquals("ok", code(key(tv, "OK")));
        assertEquals(List.of("OK"), family.sent);
    }

    @Test
    public void aWrongCodeStoresNothingAndEndsThePairing() throws Exception {
        String id = found();
        ok(sessions.pairStart(id));
        assertEquals(TvError.WRONG_CODE, code(sessions.pairFinish(id, "000000")));
        assertTrue(tvs.all().isEmpty());
        assertEquals(TvError.PAIR_CLOSED, code(sessions.pairFinish(id, "A3F09C")));
    }

    @Test
    public void pairingTheSameTvAgainKeepsItsId() throws Exception {
        String first = paired();
        assertEquals(first, paired());
        family.certificate = "c2";
        assertFalse(first.equals(paired()));
    }

    @Test
    public void theHashOfATvIsTheSameOnEveryPhoneAndAnotherInEachAccount() throws Exception {
        String hash = ok(sessions.accountHash(paired(), ACCOUNT));
        assertTrue(hash.matches("[0-9a-f]{64}"));
        // Another phone: another list, another id of the TV and another address.
        tvs.put(new PairedTv("other-phone", "android", "Quarto", "192.168.40.99", null, Map.of(PairedTv.CERTIFICATE, "c1")));
        assertEquals(hash, ok(sessions.accountHash("other-phone", ACCOUNT)));
        assertFalse(hash.equals(ok(sessions.accountHash("other-phone", "0199aaaa-0000-7000-8000-000000000002"))));
        tvs.put(new PairedTv("other-tv", "android", "Sala", "192.168.40.50", null, Map.of(PairedTv.CERTIFICATE, "c2")));
        assertFalse(hash.equals(ok(sessions.accountHash("other-tv", ACCOUNT))));
    }

    @Test
    public void aTvThatDidNotTellWhichOneItIsHasNoHash() throws Exception {
        tvs.put(new PairedTv("silent", "android", "Sala", "192.168.40.50", null, Map.of()));
        assertEquals(TvError.NO_IDENTITY, code(sessions.accountHash("silent", ACCOUNT)));
        assertEquals(TvError.UNKNOWN_TV, code(sessions.accountHash("nada", ACCOUNT)));
        assertEquals(TvError.UNKNOWN_TV, code(sessions.accountHash(null, ACCOUNT)));
        assertTrue("nothing is asked to the TV", family.links.isEmpty());
    }

    @Test
    public void limitsThePairingStarts() throws Exception {
        String id = found();
        for (int i = 0; i < limits.pairStarts; i++) {
            assertEquals("ok", code(sessions.pairStart(id)));
        }
        assertEquals(TvError.RATE_LIMITED, code(sessions.pairStart(id)));
        now.addAndGet(limits.pairWindowMs);
        assertEquals("ok", code(sessions.pairStart(found())));
    }

    @Test
    public void withOneOtherTvOfTheSameKindOnNoQuestionIsAskedOnIt() throws Exception {
        String old = paired();
        int asked = family.pairings;
        family.another = true;
        String id = found();
        assertEquals(TvError.ANOTHER_TV, code(sessions.pairStart(id, old)));
        assertEquals("no question", asked, family.pairings);
        assertEquals(TvError.PAIR_CLOSED, code(sessions.pairFinish(id, "A3F09C")));
        assertEquals(List.of(old), tvs.all().stream().map(PairedTv::id).toList());
        family.another = false;
        assertEquals("ok", code(sessions.pairStart(id, old)));
    }

    @Test
    public void aTvOfAnotherFamilyIsNeverTheRenewedOne() throws Exception {
        tvs.put(new PairedTv("roku", "roku", "Sala", "192.168.40.51", null, Map.of()));
        assertEquals(TvError.ANOTHER_TV, code(sessions.pairStart(found(), "roku")));
        assertEquals(0, family.pairings);
    }

    @Test
    public void aPairingThatLeftTheListComparesNothing() throws Exception {
        family.another = true;
        assertEquals("ok", code(sessions.pairStart(found(), "gone")));
    }

    @Test
    public void waitsForAllowOnTheTvAndTellsByEvent() throws Exception {
        family.method = TvPairing.Method.ALLOW;
        String id = found();
        family.gate = new CountDownLatch(1);
        assertEquals(TvPairing.Method.ALLOW, ok(sessions.pairStart(id)));
        assertTrue(tvs.all().isEmpty());
        family.gate.countDown();
        until(() -> events.contains("pairing:done:null"));
        assertEquals(1, tvs.all().size());
    }

    @Test
    public void aReloadCancelsTheSearchAndThePairing() throws Exception {
        family.gate = new CountDownLatch(1);
        CompletableFuture<List<FoundTv>> search = sessions.discover(null);
        sessions.cancelPending();
        assertEquals(TvError.CANCELLED, code(search));

        family.gate = new CountDownLatch(0);
        now.addAndGet(limits.searchGapMs);
        String id = found();
        ok(sessions.pairStart(id));
        sessions.cancelPending();
        until(() -> family.pairingsClosed == 1);
        assertEquals(TvError.PAIR_CLOSED, code(sessions.pairFinish(id, "A3F09C")));
    }

    @Test
    public void dropsAKeyThatWaitedTooLong() throws Exception {
        String tv = connected();
        link().drop();
        family.openGate = new CountDownLatch(1);
        CompletableFuture<Void> late = key(tv, "OK");
        until(() -> sessions.connecting(tv));
        now.addAndGet(limits.keyMaxAgeMs + 1);
        family.openGate.countDown();
        assertEquals(TvError.EXPIRED, code(late));
        assertTrue(family.sent.isEmpty());
        assertEquals("ok", code(key(tv, "BACK")));
    }

    @Test
    public void keepsAShortQueueAndASteadyRate() throws Exception {
        String tv = connected();
        link().drop();
        family.openGate = new CountDownLatch(1);
        List<CompletableFuture<Void>> answers = new ArrayList<>();
        for (int i = 0; i < limits.queue + 2; i++) {
            answers.add(key(tv, "OK"));
            if (i == 0) {
                until(() -> sessions.connecting(tv));
            }
        }
        assertEquals(TvError.BUSY, code(answers.get(limits.queue + 1)));
        family.openGate.countDown();
        for (int i = 0; i <= limits.queue; i++) {
            assertEquals("ok", code(answers.get(i)));
        }
        for (int i = family.sent.size(); i < limits.keysPerSecond; i++) {
            assertEquals("ok", code(key(tv, "OK")));
        }
        CompletableFuture<Void> over = key(tv, "OK");
        Thread.sleep(50);
        assertFalse(over.isDone());
        now.addAndGet(1000);
        assertEquals("ok", code(over));
    }

    @Test
    public void opensAgainWhenNothingWasSentAndNeverRepeatsAnUncertainKey() throws Exception {
        String tv = connected();
        link().drop();
        assertEquals("ok", code(key(tv, "OK")));
        assertTrue(link().open);

        family.keyError = new TvError(TvError.UNCERTAIN);
        assertEquals(TvError.UNCERTAIN, code(key(tv, "OK")));
        assertEquals(List.of("OK"), family.sent);
    }

    @Test
    public void hidingTheAppEmptiesTheQueueAndClosesTheConnectionLater() throws Exception {
        limits.hiddenCloseMs = 50;
        String tv = connected();
        FakeFamily.FakeLink link = link();
        sessions.setVisible(false);
        assertEquals(TvError.HIDDEN, code(key(tv, "OK")));
        until(() -> !link.open);
        sessions.setVisible(true);
        assertEquals("ok", code(key(tv, "OK")));
        assertEquals(List.of("OK"), family.sent);
    }

    /** Leaves the app for long enough to close the connections. */
    private void hideAndClose() throws Exception {
        limits.hiddenCloseMs = 1;
        sessions.setVisible(false);
        until(() -> family.links.stream().noneMatch(link -> link.open));
    }

    @Test
    public void comingBackOpensTheTvInUseBeforeThePageAsks() throws Exception {
        String tv = connected();
        int before = family.openings.get();
        hideAndClose();
        sessions.setVisible(true);
        until(() -> told.reachable);
        assertEquals(before + 1, family.openings.get());
        assertEquals("ok", code(key(tv, "OK")));
        assertEquals("the key pays no opening", before + 1, family.openings.get());
    }

    @Test
    public void aTvThatEndedTheSessionWithTheAppHiddenIsOpenedToo() throws Exception {
        connected();
        int before = family.openings.get();
        sessions.setVisible(false);
        link().drop();
        sessions.setVisible(true);
        until(() -> told.reachable);
        assertEquals(before + 1, family.openings.get());
    }

    @Test
    public void onlyTheTvUsedLastIsOpenedAgain() throws Exception {
        connected();
        family.certificate = "c2";
        family.address = "192.168.40.51";
        now.addAndGet(limits.searchGapMs);
        String last = connected();
        hideAndClose();
        int before = family.links.size();
        sessions.setVisible(true);
        until(() -> family.links.size() > before && told.reachable);
        assertEquals(last, link().tv().id());
        assertEquals(before + 1, family.links.size());
    }

    /** Hides the app with a session open, does {@code meanwhile} and comes back: how many openings that made. */
    private int openedByComingBackAfter(Runnable meanwhile) throws Exception {
        String tv = connected();
        hideAndClose();
        meanwhile.run();
        int before = family.openings.get();
        sessions.setVisible(true);
        // An opening of its own would be ahead of this command in the queue of the TV.
        family.openError = new TvError(TvError.NOT_PAIRED);
        code(sessions.wake(tv, true));
        return family.openings.get() - before - 1;
    }

    @Test
    public void nothingOpensByItselfAfterThePageIsGone() throws Exception {
        assertEquals(0, openedByComingBackAfter(() -> sessions.cancelPending()));
    }

    @Test
    public void nothingOpensByItselfOnAnotherNetwork() throws Exception {
        assertEquals(0, openedByComingBackAfter(() -> sessions.networkChanged()));
    }

    @Test
    public void nothingOpensByItselfWhenTheRemoteWasLeftBeforeTheApp() throws Exception {
        String tv = connected();
        int before = family.openings.get();
        now.addAndGet(limits.frontUsedMs + 1);
        hideAndClose();
        sessions.setVisible(true);
        family.openError = new TvError(TvError.NOT_PAIRED);
        code(sessions.wake(tv, true));
        assertEquals(before + 1, family.openings.get());
    }

    @Test
    public void aWakeOfThePageDoesNotRepeatAnOpeningThatJustFailed() throws Exception {
        String tv = connected();
        int before = family.openings.get();
        hideAndClose();
        family.openGate = new CountDownLatch(1);
        sessions.setVisible(true);
        until(() -> family.openings.get() == before + 1);
        CompletableFuture<TvStatus> asked = sessions.wake(tv, false);
        family.openError = new TvError(TvError.UNREACHABLE);
        family.openGate.countDown();
        assertEquals(TvError.UNREACHABLE, code(asked));
        assertEquals(before + 1, family.openings.get());
        assertEquals("the next one tries again", TvError.UNREACHABLE, code(sessions.wake(tv, false)));
        assertEquals(before + 2, family.openings.get());
    }

    @Test
    public void aNetworkChangeClosesTheConnection() throws Exception {
        String tv = connected();
        FakeFamily.FakeLink link = link();
        sessions.networkChanged();
        until(() -> !link.open);
        assertFalse(sessions.list().get(0).status().reachable);
        network = AddressRulesTest.network("192.168.77.23", 24, "192.168.77.1");
        assertEquals("ok", code(key(tv, "OK")));
    }

    /** The closing goes on in another thread: it neither drops the next command nor lends it the old connection. */
    @Test
    public void aCommandRightAfterANetworkChangeOpensAConnectionOfItsOwn() throws Exception {
        String tv = connected();
        int before = family.openings.get();
        for (int change = 1; change <= 50; change++) {
            now.addAndGet(1_000);
            sessions.networkChanged();
            assertEquals("ok", code(key(tv, "OK")));
            assertEquals(before + change, family.openings.get());
        }
        until(() -> family.links.stream().filter(link -> link.open).count() == 1);
    }

    @Test
    public void asksToPairWhenTheTvIsNotTheOneThatWasPaired() throws Exception {
        String tv = connected();
        link().drop();
        family.openError = new TvError(TvError.NOT_PAIRED);
        assertEquals(TvError.NOT_PAIRED, code(sessions.wake(tv, false)));
        until(() -> events.contains("state:false:true"));
        assertTrue(sessions.list().get(0).status().needsPairing);
    }

    @Test
    public void asksToPairWhenTheTvEndsTheConnectionRefusingThisPhone() throws Exception {
        connected();
        link().open = false;
        link().listener.onClosed(new TvError(TvError.NOT_PAIRED));
        assertTrue(events.contains("state:false:true"));
        assertTrue(sessions.list().get(0).status().needsPairing);
    }

    @Test
    public void anOldConnectionDoesNotSpeakForTheTv() throws Exception {
        String tv = connected();
        FakeFamily.FakeLink old = link();
        old.drop();
        assertEquals("ok", code(key(tv, "OK")));
        events.clear();
        old.listener.onState(new TvState("off", "old", null));
        old.listener.onClosed(new TvError(TvError.NOT_PAIRED));
        assertTrue(events.isEmpty());
        TvStatus status = sessions.list().get(0).status();
        assertTrue(status.reachable);
        assertFalse(status.needsPairing);
        assertEquals(new TvState("on", null, 22), status.state);
    }

    @Test
    public void powersOffOnceAndForgets() throws Exception {
        String tv = connected();
        assertEquals("off", ok(sessions.powerOff(tv)));
        assertEquals(List.of("POWER"), family.sent);
        ok(sessions.forget(tv));
        assertTrue(sessions.list().isEmpty());
        assertFalse(link().open);
        assertEquals(TvError.UNKNOWN_TV, code(key(tv, "OK")));
    }

    @Test
    public void forgettingWithoutAnIdIsRefused() throws Exception {
        String tv = paired();
        assertEquals(TvError.UNKNOWN_TV, code(sessions.forget(null)));
        assertNotNull(tvs.get(tv));
    }

    @Test
    public void aTvThatChangesTooFastDoesNotFloodThePage() throws Exception {
        connected();
        events.clear();
        for (int i = 1; i <= 500; i++) {
            link().listener.onState(new TvState("on", "app" + i, null));
        }
        assertTrue(events.size() + " events", events.size() <= limits.statesPerSecond);
        now.addAndGet(1_000);
        until(() -> "app500".equals(told.state.app()));
        assertTrue(events.size() + " events", events.size() <= limits.statesPerSecond + 1);
    }

    @Test
    public void whatTheFamilyLacksIsUnsupported() throws Exception {
        String tv = connected();
        assertEquals(TvError.UNSUPPORTED, code(sessions.apps(tv)));
        assertEquals(TvError.UNSUPPORTED, code(sessions.openSettings(tv, "WIFI")));
        assertEquals(TvError.UNSUPPORTED, code(sessions.inputs(tv)));
        assertEquals(TvError.UNSUPPORTED, code(sessions.selectInput(tv, "HW1")));
        assertEquals(TvError.UNSUPPORTED, code(sessions.launchApp(tv, "com.example.app")));
    }

    @Test
    public void opensOnlyAnAppOfTheListOfTheTv() throws Exception {
        String tv = connected();
        family.apps = List.of(new TvApp("com.example.app", "Exemplo"));
        assertEquals("ok", code(sessions.launchApp(tv, "com.example.app")));
        assertEquals(TvError.INVALID, code(sessions.launchApp(tv, "com.example.other")));
        assertEquals(List.of("app:com.example.app"), family.sent);
    }

    @Test
    public void sendsTheWakePacketToTheBroadcastAddress() throws Exception {
        try (DatagramSocket tv = new DatagramSocket(0, InetAddress.getLoopbackAddress())) {
            tv.setSoTimeout(5000);
            DatagramPacket packet = new DatagramPacket(new byte[200], 200);
            WakePacket.send("02:00:5E:10:20:30", tv.getLocalAddress(), new int[] { tv.getLocalPort() }, socket -> {});
            tv.receive(packet);
            assertEquals(102, packet.getLength());
        }
        assertNotNull(sessions.list());
    }

    // --- the debugging port of a TV ---------------------------------------------------------------

    @Test
    public void tellsThePermissionOfEachTvAlsoBeforeItsSession() throws Exception {
        String tv = paired();
        assertNull(sessions.list().get(0).status().adb);
        family.adb = "missing";
        assertEquals("missing", sessions.list().get(0).status().adb);
        assertEquals("missing", ok(sessions.wake(tv, false)).adb);
        assertEquals("missing", told.adb);
    }

    @Test
    public void theKeysGoOnWhileTheTvWaitsForThePerson() throws Exception {
        String tv = paired();
        family.adb = "missing";
        family.adbGate = new CountDownLatch(1);
        CompletableFuture<Void> asked = sessions.allowAdb(tv);
        until(() -> told != null && "pending".equals(told.adb));
        assertEquals("ok", code(sessions.key(tv, "OK", TvLink.Direction.SHORT, 1_500)));
        assertEquals("one notice at a time", TvError.BUSY, code(sessions.allowAdb(tv)));
        family.adbGate.countDown();
        assertEquals("ok", code(asked));
        until(() -> "granted".equals(told.adb));
    }

    @Test
    public void aLongTaskRunsBesideTheKeysAndTellsTheStateAtTheEnd() throws Exception {
        String tv = paired();
        family.adb = "granted";
        assertEquals("ok", code(sessions.key(tv, "OK", TvLink.Direction.SHORT, 1_500)));
        CountDownLatch gate = new CountDownLatch(1);
        CompletableFuture<String> task = sessions.aside(tv, found -> {
            try {
                gate.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                throw new TvError(TvError.FAILED);
            }
            // The TV refused this phone meanwhile.
            family.adb = "missing";
            throw new TvError(TvError.ADB_UNAUTHORIZED);
        });
        assertEquals("ok", code(sessions.key(tv, "OK", TvLink.Direction.SHORT, 1_500)));
        assertFalse(task.isDone());
        gate.countDown();
        assertEquals(TvError.ADB_UNAUTHORIZED, code(task));
        until(() -> "missing".equals(told.adb));
        assertEquals(tv, ok(sessions.aside(tv, PairedTv::id)));
        assertEquals(TvError.UNKNOWN_TV, code(sessions.aside("outra", PairedTv::id)));
        sessions.setVisible(false);
        assertEquals(TvError.HIDDEN, code(sessions.aside(tv, PairedTv::id)));
    }

    @Test
    public void aRefusedRequestSaysWhyAndIsMissingAgain() throws Exception {
        String tv = paired();
        family.adb = "missing";
        family.adbError = new TvError(TvError.ADB_UNAUTHORIZED);
        assertEquals(TvError.ADB_UNAUTHORIZED, code(sessions.allowAdb(tv)));
        until(() -> "missing".equals(told.adb));
        assertEquals(TvError.UNKNOWN_TV, code(sessions.allowAdb("outra")));
    }

    @Test
    public void leavingThePageOrTheAppEndsTheNotice() throws Exception {
        String tv = paired();
        family.adb = "missing";
        family.adbGate = new CountDownLatch(1);
        for (Runnable leave : List.<Runnable>of(
            () -> sessions.cancelAdb(tv),
            () -> sessions.cancelPending(),
            () -> sessions.setVisible(false),
            // Last: it also closes the sessions, a little later.
            () -> sessions.networkChanged()
        )) {
            sessions.setVisible(true);
            CompletableFuture<Void> asked = sessions.allowAdb(tv);
            until(() -> told != null && "pending".equals(told.adb));
            leave.run();
            assertEquals(TvError.CANCELLED, code(asked));
            until(() -> "missing".equals(told.adb));
        }
        sessions.setVisible(false);
        assertEquals("nothing is asked with the app hidden", TvError.HIDDEN, code(sessions.allowAdb(tv)));
        sessions.cancelAdb("outra");
        sessions.cancelAdb(null);
    }

    @Test
    public void theKeysDoNotWaitForAnAppListWithAWayOfItsOwn() throws Exception {
        String tv = paired();
        family.appsAside = true;
        family.apps = List.of(new TvApp("com.example.app", "Exemplo"));
        family.gate = new CountDownLatch(1);
        CompletableFuture<List<TvApp>> apps = sessions.apps(tv);
        assertEquals("ok", code(sessions.key(tv, "OK", TvLink.Direction.SHORT, 1_500)));
        assertFalse(apps.isDone());
        family.gate.countDown();
        assertEquals(family.apps, ok(apps));
        family.apps = null;
        assertEquals(TvError.UNSUPPORTED, code(sessions.apps(tv)));
    }

    @Test
    public void anIdNoTvOfTheFamilyHasIsRefusedBeforeTheTvIsAsked() throws Exception {
        String tv = paired();
        // Without a list the TV would answer "unsupported".
        assertEquals(TvError.INVALID, code(sessions.launchApp(tv, "com.example.app;reboot")));
    }
}
