package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Socket;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** Turning a TV on, and what its connection leaves behind. No packet leaves this computer. */
public class TvWakeTest {

    private static final String TV = "tv";
    private static final String OTHER = "other";
    private static final String MAC = "02:00:5E:10:20:30";
    /** A thread that looked at a stopped clock this often did all that this time asks of it, and only waits for more. */
    private static final int SEEN = 10;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    /** How much the time moves each time somebody looks at it; 0 stops it. */
    private volatile long step = 250;
    /** The time as each thread last saw it: another thread may move the clock between a look and what comes of it. */
    private final ThreadLocal<Long> seenAt = ThreadLocal.withInitial(now::get);
    /** How often each thread looked at the time since {@link #seenBy} last asked. */
    private final Map<Thread, Integer> looks = new ConcurrentHashMap<>();
    private final TvLimits limits = new TvLimits();
    private final StartingTv family = new StartingTv();
    private final List<String> packets = Collections.synchronizedList(new ArrayList<>());
    /** When each of {@link #packets} left. */
    private final List<Long> sentAt = Collections.synchronizedList(new ArrayList<>());
    private volatile LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
    private PairedTvs tvs;
    private TvSessions sessions;

    private interface Step {
        void run() throws Exception;
    }

    /** A family whose TV answers with {@link #error} until {@link #startsAt}. */
    private final class StartingTv implements TvFamily {

        final AtomicInteger opened = new AtomicInteger();
        final List<String> pressed = Collections.synchronizedList(new ArrayList<>());
        volatile long startsAt;
        volatile String error = TvError.UNREACHABLE;
        volatile boolean turnsOn = true;
        volatile String power = "off";
        volatile Step whileOpening = () -> {};
        /** How long an opening takes from {@link #startsAt} on, by the clock of the test. */
        volatile long opensInMs;
        volatile Thread openedBy;
        volatile Thread closedBy;

        @Override
        public String id() {
            return "android";
        }

        @Override
        public Set<Feature> features() {
            return Set.of(Feature.KEY, Feature.WAKE);
        }

        @Override
        public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
            openedBy = Thread.currentThread();
            if (tv.id().equals(TV)) {
                opened.incrementAndGet();
                try {
                    whileOpening.run();
                } catch (Exception e) {
                    throw new TvError(TvError.FAILED);
                }
                if (now.get() < startsAt) {
                    throw new TvError(error);
                }
                long taken = left.atMost(opensInMs);
                now.addAndGet(taken);
                if (taken < opensInMs) {
                    throw new TvError(TvError.UNREACHABLE);
                }
            }
            listener.onState(new TvState(power, null, null));
            return new TvLink() {
                private volatile boolean open = true;

                @Override
                public PairedTv tv() {
                    return tv;
                }

                @Override
                public boolean isOpen() {
                    return open;
                }

                @Override
                public void key(String key, Direction direction) {
                    pressed.add(key);
                }

                @Override
                public void powerOn(TimeLeft left) throws TvError {
                    if (!turnsOn) {
                        TvLink.super.powerOn(left);
                    }
                    pressed.add("POWER");
                }

                @Override
                public void close() {
                    open = false;
                    closedBy = Thread.currentThread();
                }
            };
        }
    }

    @Before
    public void setUp() throws Exception {
        // This TV never says that it is on after the button.
        limits.powerOnConfirmMs = 0;
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        tvs.put(new PairedTv(TV, "android", "Sala", "192.168.40.50", MAC, Map.of()));
        tvs.put(new PairedTv(OTHER, "android", "Quarto", "192.168.40.51", null, Map.of()));
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            new NetworkAccess() {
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
            },
            address -> true,
            limits,
            this::look,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
        sessions.wakeSockets = () -> capture(null);
    }

    @After
    public void tearDown() {
        sessions.close();
    }

    private long look() {
        long seen = now.addAndGet(step);
        seenAt.set(seen);
        looks.merge(Thread.currentThread(), 1, Integer::sum);
        return seen;
    }

    /** Keeps what would be sent; a send to {@code failing} ends with an error. */
    private DatagramSocket capture(String failing) throws SocketException {
        return new DatagramSocket() {
            @Override
            public void send(DatagramPacket packet) throws SocketException {
                String target = packet.getAddress().getHostAddress();
                if (target.equals(failing)) {
                    throw new SocketException("no route");
                }
                packets.add(target + ":" + packet.getPort());
                sentAt.add(seenAt.get());
            }
        };
    }

    private static String code(CompletableFuture<?> answer) throws Exception {
        try {
            answer.get(10, TimeUnit.SECONDS);
            return "ok";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private static void until(BooleanSupplier done) throws Exception {
        for (int i = 0; i < 1_000 && !done.getAsBoolean(); i++) {
            Thread.sleep(10);
        }
        assertTrue(done.getAsBoolean());
    }

    private CompletableFuture<Void> key(String tv) {
        return sessions.key(tv, "OK", TvLink.Direction.SHORT, limits.keyMaxAgeMs);
    }

    /** A wake that waits for a TV that never starts, with the time stopped. */
    private CompletableFuture<TvStatus> waiting() throws Exception {
        step = 0;
        family.startsAt = Long.MAX_VALUE;
        int before = family.opened.get();
        CompletableFuture<TvStatus> wake = sessions.wake(TV, true);
        until(() -> family.opened.get() > before);
        return wake;
    }

    /** The threads at work beside the lanes, as the one of the packets. */
    private int beside() {
        return ((ThreadPoolExecutor) sessions.pool).getActiveCount();
    }

    /** Waits until {@code lanes} and every thread beside them saw the time as it is, or {@code over}. */
    private void seenBy(int lanes, BooleanSupplier over) throws Exception {
        looks.clear();
        until(
            () ->
                over.getAsBoolean() ||
                looks.values().stream().filter(times -> times >= SEEN).count() >= lanes + beside()
        );
    }

    /**
     * A wake whose time only this thread moves, {@code ms} at once: both the lane, which tries to connect, and the thread
     * of the packets see each time before the next one, however late the computer runs them.
     */
    private String wakeInStepsOf(long ms) throws Exception {
        step = 0;
        CompletableFuture<TvStatus> wake = sessions.wake(TV, true);
        seenBy(1, wake::isDone);
        while (!wake.isDone()) {
            now.addAndGet(ms);
            seenBy(1, wake::isDone);
        }
        return code(wake);
    }

    /** For a test of exactly one packet: the time stands still, however long the opening takes. */
    private void slowOpeningWithTheTimeStopped() {
        step = 0;
        family.whileOpening = () -> Thread.sleep(100);
    }

    @Test
    public void thePacketGoesToTheNetworkToTheLimitedBroadcastAndToTheLastAddress() throws Exception {
        slowOpeningWithTheTimeStopped();
        assertEquals("ok", code(sessions.wake(TV, true)));
        assertEquals(
            List.of(
                "192.168.40.255:9",
                "192.168.40.255:7",
                "255.255.255.255:9",
                "255.255.255.255:7",
                "192.168.40.50:9",
                "192.168.40.50:7"
            ),
            packets
        );
    }

    @Test
    public void aTargetThatFailsDoesNotHideTheOther() throws Exception {
        slowOpeningWithTheTimeStopped();
        sessions.wakeSockets = () -> capture("192.168.40.255");
        assertEquals("ok", code(sessions.wake(TV, true)));
        assertEquals(
            List.of("255.255.255.255:9", "255.255.255.255:7", "192.168.40.50:9", "192.168.40.50:7"),
            packets
        );
    }

    @Test
    public void waitsForATvThatIsStarting() throws Exception {
        family.startsAt = now.get() + 8_000;
        assertTrue(sessions.wake(TV, true).get(10, TimeUnit.SECONDS).reachable);
        assertTrue(family.opened.get() > 1);
        assertEquals("the button comes after the wait", List.of("POWER"), family.pressed);
    }

    @Test
    public void stopsWaitingAtTheLimit() throws Exception {
        long start = now.get();
        family.startsAt = Long.MAX_VALUE;
        assertEquals(TvError.UNREACHABLE, code(sessions.wake(TV, true)));
        assertTrue(family.opened.get() > 1);
        assertTrue(now.get() - start >= limits.wakeWaitMs);
    }

    /** When each wake packet left, once none is on its way; one goes to three addresses, on two ports. */
    private List<Long> wakes() throws Exception {
        until(() -> beside() == 0);
        assertEquals(0, sentAt.size() % 6);
        List<Long> wakes = new ArrayList<>();
        for (int i = 0; i < sentAt.size(); i += 6) {
            wakes.add(sentAt.get(i));
        }
        return wakes;
    }

    private void atMostOneASecond(List<Long> wakes) {
        for (int i = 1; i < wakes.size(); i++) {
            assertTrue(wakes.toString(), wakes.get(i) - wakes.get(i - 1) >= 1_000);
        }
    }

    @Test
    public void thePacketIsRepeatedUntilTheTvAnswers() throws Exception {
        family.startsAt = now.get() + 10_000;
        assertEquals("ok", wakeInStepsOf(500));
        List<Long> wakes = wakes();
        assertTrue(wakes.toString(), wakes.size() >= 5);
        atMostOneASecond(wakes);
        assertTrue(wakes.toString(), wakes.get(wakes.size() - 1) < family.startsAt + limits.wakeRetryMs);
        assertEquals(List.of("POWER"), family.pressed);
    }

    @Test
    public void noPacketLeavesAfterTheLimit() throws Exception {
        limits.wakeWaitMs = 20_000;
        long start = now.get();
        family.startsAt = Long.MAX_VALUE;
        // The tries to connect fall between the packets, so the last rest of the lane goes past the limit.
        family.whileOpening = () -> {
            now.addAndGet(500);
            family.whileOpening = () -> {};
        };
        assertEquals(TvError.UNREACHABLE, wakeInStepsOf(500));
        List<Long> wakes = wakes();
        assertTrue(wakes.toString(), wakes.size() >= 10);
        atMostOneASecond(wakes);
        assertTrue(wakes.toString(), wakes.get(wakes.size() - 1) - start < limits.wakeWaitMs);
    }

    @Test
    public void aPacketThatFailsDoesNotEndTheWait() throws Exception {
        family.startsAt = now.get() + 10_000;
        AtomicInteger opened = new AtomicInteger();
        sessions.wakeSockets = () -> {
            if (opened.incrementAndGet() > 1) {
                throw new SocketException("no network");
            }
            return capture(null);
        };
        assertEquals("ok", wakeInStepsOf(500));
        assertTrue(opened.get() > 2);
    }

    @Test
    public void onlyATvThatIsNotThereYetIsWaitedFor() throws Exception {
        family.startsAt = Long.MAX_VALUE;
        for (String error : List.of(TvError.NOT_PAIRED, TvError.FAILED, TvError.UNCERTAIN)) {
            family.opened.set(0);
            family.error = error;
            assertEquals(error, code(sessions.wake(TV, true)));
            assertEquals(error, 1, family.opened.get());
        }
        network = null;
        assertEquals(TvError.NO_NETWORK, code(sessions.wake(TV, true)));
    }

    @Test
    public void withoutAPacketThereIsNoWait() throws Exception {
        family.startsAt = Long.MAX_VALUE;
        tvs.put(new PairedTv(TV, "android", "Sala", "192.168.40.50", null, Map.of()));
        assertEquals(TvError.NO_ADDRESS, code(sessions.wake(TV, true)));
        assertEquals(1, family.opened.get());
        assertTrue(packets.isEmpty());
    }

    @Test
    public void aNetworkThatIsNotPrivateGetsNoPacket() throws Exception {
        for (LocalNetwork other : List.of(
            AddressRulesTest.network("203.0.113.5", 24, "203.0.113.1"),
            AddressRulesTest.network("100.64.0.5", 10, "100.64.0.1"),
            AddressRulesTest.network("192.168.40.23", 32, "192.168.40.1")
        )) {
            network = other;
            assertEquals(TvError.NO_NETWORK, code(sessions.wake(TV, true)));
        }
        assertTrue(packets.toString(), packets.isEmpty());
        assertTrue(family.pressed.isEmpty());
    }

    @Test
    public void anAddressOfManyDevicesGetsNoPacket() throws Exception {
        family.startsAt = Long.MAX_VALUE;
        for (String mac : List.of("01:00:5E:10:20:30", "FF:FF:FF:FF:FF:FF")) {
            tvs.put(new PairedTv(TV, "android", "Sala", "192.168.40.50", mac, Map.of()));
            assertEquals(TvError.NO_ADDRESS, code(sessions.wake(TV, true)));
        }
        assertTrue(packets.toString(), packets.isEmpty());
    }

    /** The window of a Samsung, whose opening may take long after it answers. */
    private long startsLate(long afterMs, long opensInMs) {
        limits.wakeWaitMs = 65_000;
        family.opensInMs = opensInMs;
        long start = now.get();
        family.startsAt = start + afterMs;
        return start;
    }

    @Test
    public void aTvThatOpensNearTheEndOfItsWindowEndsInsideTheTotal() throws Exception {
        long start = startsLate(63_000, 40_000);
        assertEquals(TvError.UNCERTAIN, code(sessions.wake(TV, true)));
        long took = now.get() - start;
        // The time moves at each look, so it ends a little after.
        assertTrue(String.valueOf(took), took >= limits.turnOnMs && took < limits.turnOnMs + 5_000);
        assertTrue("no late key", family.pressed.isEmpty());
    }

    @Test
    public void aTvThatAnswersLateInItsWindowStillTurnsOn() throws Exception {
        for (long afterMs : new long[] { 45_000, 63_000 }) {
            long start = startsLate(afterMs, 15_000);
            family.pressed.clear();
            assertEquals("still_off", sessions.wake(TV, true).get(10, TimeUnit.SECONDS).turnOn);
            assertEquals(List.of("POWER"), family.pressed);
            assertTrue(now.get() - start < limits.turnOnMs);
            sessions.networkChanged();
            until(() -> family.closedBy != null);
            family.closedBy = null;
        }
    }

    @Test
    public void aRequestThatWaitedForAllItsTimeSendsNothing() throws Exception {
        CountDownLatch answers = new CountDownLatch(1);
        family.whileOpening = () -> assertTrue(answers.await(10, TimeUnit.SECONDS));
        CompletableFuture<TvStatus> page = sessions.wake(TV, false);
        until(() -> family.opened.get() == 1);
        CompletableFuture<TvStatus> wake = sessions.wake(TV, true);
        now.addAndGet(limits.turnOnMs);
        answers.countDown();
        assertEquals("ok", code(page));
        assertEquals(TvError.EXPIRED, code(wake));
        assertTrue(packets.isEmpty());
        assertTrue(family.pressed.isEmpty());
    }

    /** A silent TV holds each try to connect for seconds. */
    @Test
    public void thePacketIsRepeatedWhileOneTryToConnectLasts() throws Exception {
        step = 0;
        family.whileOpening = () -> {
            // The lane is here, so only the thread of the packets looks at the time.
            seenBy(0, () -> false);
            while (packets.size() < 18) {
                now.addAndGet(500);
                seenBy(0, () -> false);
            }
            family.whileOpening = () -> {};
        };
        assertEquals("ok", code(sessions.wake(TV, true)));
        assertEquals("one try", 1, family.opened.get());
        atMostOneASecond(wakes());
    }

    @Test
    public void aTvInStandbyWithAnOpenSessionGetsThePacketToo() throws Exception {
        assertEquals("ok", code(key(TV)));
        assertTrue(packets.isEmpty());
        assertEquals("ok", code(sessions.wake(TV, true)));
        assertFalse(packets.isEmpty());
        assertEquals(List.of("OK", "POWER"), family.pressed);
    }

    @Test
    public void onlyWhatTheTvSaysCountsAsOn() throws Exception {
        assertEquals("still_off", sessions.wake(TV, true).get(10, TimeUnit.SECONDS).turnOn);
        assertEquals(null, sessions.wake(TV, false).get(10, TimeUnit.SECONDS).turnOn);
    }

    @Test
    public void aTvThatIsOnGetsNeitherPacketNorButton() throws Exception {
        family.power = "on";
        assertEquals("ok", code(key(TV)));
        assertEquals("on", sessions.wake(TV, true).get(10, TimeUnit.SECONDS).turnOn);
        assertTrue(packets.isEmpty());
        assertEquals(List.of("OK"), family.pressed);
    }

    @Test
    public void openingTheRemoteNeitherWaitsNorPresses() throws Exception {
        family.startsAt = Long.MAX_VALUE;
        assertEquals(TvError.UNREACHABLE, code(sessions.wake(TV, false)));
        assertEquals(1, family.opened.get());
        family.startsAt = 0;
        assertEquals("ok", code(sessions.wake(TV, false)));
        assertTrue(family.pressed.isEmpty());
        assertTrue(packets.isEmpty());
    }

    @Test
    public void aFamilyWithoutTheButtonStillOpens() throws Exception {
        family.turnsOn = false;
        assertTrue(sessions.wake(TV, true).get(10, TimeUnit.SECONDS).reachable);
        assertTrue(family.pressed.isEmpty());
    }

    @Test
    public void anotherCommandEndsTheWait() throws Exception {
        CompletableFuture<TvStatus> wake = waiting();
        assertEquals(TvError.UNREACHABLE, code(key(TV)));
        assertEquals(TvError.UNCERTAIN, code(wake));
    }

    /** What the request answers while {@code ender}, which ends it, is held between its two steps. */
    private String answerWhileEnding(CompletableFuture<TvStatus> wake, Runnable ender) throws Exception {
        CountDownLatch answered = new CountDownLatch(1);
        sessions.whileEnding = () -> {
            try {
                answered.await(20, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        CompletableFuture<Void> ending = CompletableFuture.runAsync(ender, sessions.pool);
        try {
            return code(wake);
        } finally {
            answered.countDown();
            ending.get(10, TimeUnit.SECONDS);
        }
    }

    @Test
    public void aRequestThatSeesItsTurnIsOverKnowsItWasEnded() throws Exception {
        assertEquals(TvError.UNCERTAIN, answerWhileEnding(waiting(), () -> key(TV)));
    }

    @Test
    public void aRequestThatSeesTheAppIsHiddenKnowsItWasEnded() throws Exception {
        assertEquals(TvError.UNCERTAIN, answerWhileEnding(waiting(), () -> sessions.setVisible(false)));
    }

    @Test
    public void aRequestMadeWhileAnotherIsEndedGoesOn() throws Exception {
        CompletableFuture<TvStatus> old = waiting();
        AtomicReference<CompletableFuture<TvStatus>> made = new AtomicReference<>();
        sessions.whileEnding = () -> {
            sessions.whileEnding = () -> {};
            made.set(sessions.wake(TV, true));
            family.startsAt = 0;
            step = 250;
        };
        sessions.cancelPending();
        assertEquals("ok", code(made.get()));
        assertNotEquals("the old one ended", "ok", code(old));
    }

    @Test
    public void thePageThatOnlyOpensTheRemoteDoesNotEndTheWait() throws Exception {
        CompletableFuture<TvStatus> wake = waiting();
        CompletableFuture<TvStatus> page = sessions.wake(TV, false);
        family.startsAt = 0;
        step = 250;
        assertEquals("ok", code(wake));
        assertEquals("ok", code(page));
    }

    private void endsTheWait(Runnable leave) throws Exception {
        CompletableFuture<TvStatus> wake = waiting();
        leave.run();
        // Long enough for another packet, if somebody still waited.
        step = 250;
        assertNotEquals("ok", code(wake));
        assertTrue(family.pressed.isEmpty());
        assertEquals("only the first packet", 1, wakes().size());
    }

    @Test
    public void leavingThePageEndsTheWait() throws Exception {
        endsTheWait(() -> sessions.cancelPending());
    }

    @Test
    public void hidingTheAppEndsTheWait() throws Exception {
        endsTheWait(() -> sessions.setVisible(false));
    }

    @Test
    public void anotherNetworkEndsTheWait() throws Exception {
        endsTheWait(() -> sessions.networkChanged());
    }

    @Test
    public void forgettingTheTvEndsTheWait() throws Exception {
        // Forgetting runs on another thread; the time may only move again once it is done.
        endsTheWait(() -> sessions.forget(TV).join());
    }

    @Test
    public void theWaitDoesNotHoldAnotherTv() throws Exception {
        CompletableFuture<TvStatus> wake = waiting();
        assertEquals("ok", code(key(OTHER)));
        assertFalse(wake.isDone());
    }

    @Test
    public void nothingRunsOnceTheConnectionIsClosed() throws Exception {
        assertEquals("nothing to look for yet", 0, sessions.timer.getQueue().size());
        limits.idleCheckMs = 10;
        limits.laneIdleMs = 10;
        step = 0;
        assertEquals("ok", code(key(TV)));
        until(() -> sessions.timer.getQueue().size() == 1);
        Thread lane = family.openedBy;
        now.addAndGet(limits.idleCloseMs + 1);
        until(() -> family.closedBy != null);
        until(() -> sessions.timer.getQueue().isEmpty() && sessions.timer.getActiveCount() == 0);
        until(() -> !lane.isAlive());
        assertEquals("the next command starts again", "ok", code(key(TV)));
    }

    @Test
    public void closingDoesNotTouchTheConnectionsOnTheThreadOfTheApp() throws Exception {
        assertEquals("ok", code(key(TV)));
        sessions.close();
        until(() -> family.closedBy != null);
        assertNotEquals(Thread.currentThread(), family.closedBy);
        // The app may close it again.
        sessions.close();
    }
}
