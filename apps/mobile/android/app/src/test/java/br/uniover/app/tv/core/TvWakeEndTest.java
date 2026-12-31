package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** How a request to turn a TV on ends before the TV is on: what it still sends, what it answers and what it leaves open. */
public class TvWakeEndTest {

    private static final String TV = "tv";
    /** One wake packet goes to three addresses, on two ports. */
    private static final int ONE_PACKET = 6;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    /** The time only moves when a test moves it. */
    private final AtomicLong now = new AtomicLong(1_000_000);
    private final TvLimits limits = new TvLimits();
    private final SleepingTv family = new SleepingTv();
    private final AtomicInteger packets = new AtomicInteger();
    private TvSessions sessions;

    /** A TV that takes the session in standby and tells its power only when it is asked. */
    private final class SleepingTv implements TvFamily {

        final AtomicInteger opened = new AtomicInteger();
        final AtomicInteger closed = new AtomicInteger();
        final AtomicInteger looks = new AtomicInteger();
        final List<String> pressed = Collections.synchronizedList(new ArrayList<>());
        volatile TvLook power = TvLook.STANDBY;
        volatile long settleMs = 60_000;
        /** What happens while the TV is asked for its power. */
        volatile Runnable whenLooked = () -> {};
        /** What happens once the TV took the session. */
        volatile Runnable whenOpened = () -> {};
        /** Holds each key. */
        volatile CountDownLatch keys = new CountDownLatch(0);

        @Override
        public String id() {
            return "android";
        }

        @Override
        public Set<Feature> features() {
            return Set.of(Feature.KEY, Feature.WAKE);
        }

        @Override
        public boolean asksPower() {
            return true;
        }

        @Override
        public long wakeSettleMs() {
            return settleMs;
        }

        @Override
        public TvLook look(PairedTv tv, TimeLeft left) {
            looks.incrementAndGet();
            whenLooked.run();
            return power;
        }

        @Override
        public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) {
            opened.incrementAndGet();
            whenOpened.run();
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
                public void key(String key, Direction direction) throws TvError {
                    pressed.add(key);
                    try {
                        assertTrue(keys.await(10, TimeUnit.SECONDS));
                    } catch (InterruptedException e) {
                        throw new TvError(TvError.FAILED);
                    }
                }

                @Override
                public void powerOn(TimeLeft left) {
                    pressed.add("POWER");
                }

                @Override
                public void close() {
                    open = false;
                    closed.incrementAndGet();
                }
            };
        }
    }

    @Before
    public void setUp() throws Exception {
        limits.powerOnPollMs = 5;
        // The questions beside the commands would count as looks of the request.
        limits.lookMs = 60_000;
        PairedTvs tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        tvs.put(new PairedTv(TV, "android", "Sala", "192.168.40.50", "02:00:5E:10:20:30", Map.of()));
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            new NetworkAccess() {
                @Override
                public LocalNetwork current() {
                    return AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
                }

                @Override
                public NetworkAccess snapshot() {
                    return this;
                }

                @Override
                public void bind(Socket socket) {}

                @Override
                public void bind(DatagramSocket socket) {}
            },
            address -> true,
            limits,
            now::get,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
        sessions.wakeSockets = () ->
            new DatagramSocket() {
                @Override
                public void send(DatagramPacket packet) {
                    packets.incrementAndGet();
                }
            };
    }

    @After
    public void tearDown() {
        family.keys.countDown();
        sessions.close();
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

    private CompletableFuture<Void> key() {
        return sessions.key(TV, "OK", TvLink.Direction.SHORT, limits.keyMaxAgeMs);
    }

    private boolean reachable() throws TvError {
        return sessions.list().get(0).status().reachable;
    }

    /** A command that holds the TV until {@link SleepingTv#keys} lets it go. */
    private CompletableFuture<Void> busyTv() throws Exception {
        family.keys = new CountDownLatch(1);
        CompletableFuture<Void> key = key();
        until(() -> family.pressed.contains("OK"));
        return key;
    }

    /** A request whose TV took the session and stays in standby. */
    private CompletableFuture<TvStatus> settling() throws Exception {
        CompletableFuture<TvStatus> wake = sessions.wake(TV, true);
        until(() -> family.opened.get() == 1 && family.looks.get() > 3);
        assertFalse(wake.isDone());
        return wake;
    }

    // --- cancelled ----------------------------------------------------------------------------------

    @Test
    public void leavingWhileTheTvSettlesPressesNothing() throws Exception {
        CompletableFuture<TvStatus> wake = settling();
        sessions.cancelPending();
        assertEquals("a packet had left", TvError.UNCERTAIN, code(wake));
        assertEquals(List.of(), family.pressed);
        assertEquals(ONE_PACKET, packets.get());
        assertEquals("the session was only of this request", 1, family.closed.get());
        assertFalse(reachable());
    }

    @Test
    public void aRequestWhoseTurnIsOverPressesNothing() throws Exception {
        limits.powerOnConfirmMs = 0;
        CompletableFuture<TvStatus> wake = settling();
        CountDownLatch answered = new CountDownLatch(1);
        // Holds who ends it between the two steps: the turn is over, and nobody told the request yet.
        sessions.whileEnding = () -> {
            try {
                answered.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        CompletableFuture<Void> leaving = CompletableFuture.runAsync(sessions::cancelPending, sessions.pool);
        try {
            assertEquals(TvError.UNCERTAIN, code(wake));
        } finally {
            answered.countDown();
            leaving.get(5, TimeUnit.SECONDS);
        }
        assertEquals(List.of(), family.pressed);
    }

    @Test
    public void anotherRequestWhileTheTvSettlesTakesItsPlace() throws Exception {
        CompletableFuture<TvStatus> first = settling();
        family.settleMs = 0;
        limits.powerOnConfirmMs = 0;
        CompletableFuture<TvStatus> second = sessions.wake(TV, true);
        assertEquals(TvError.UNCERTAIN, code(first));
        assertEquals("ok", code(second));
        assertEquals("only the button of the second one", List.of("POWER"), family.pressed);
        assertEquals("the second one waited for the session", 0, family.closed.get());
    }

    @Test
    public void aRequestReplacedWhileItWaitedSendsNothing() throws Exception {
        family.settleMs = 0;
        limits.powerOnConfirmMs = 0;
        CompletableFuture<Void> key = busyTv();
        CompletableFuture<TvStatus> first = sessions.wake(TV, true);
        CompletableFuture<TvStatus> second = sessions.wake(TV, true);
        assertEquals("nobody waits for it", TvError.CANCELLED, code(first));
        assertEquals(0, packets.get());
        family.keys.countDown();
        assertEquals("ok", code(key));
        assertEquals("ok", code(second));
        assertEquals("only the packet of the second one", ONE_PACKET, packets.get());
        assertEquals(List.of("OK", "POWER"), family.pressed);
    }

    @Test
    public void aSessionThatOpensAfterTheRequestEndedIsNotKept() throws Exception {
        family.whenOpened = () -> sessions.cancelPending();
        assertEquals(TvError.UNCERTAIN, code(sessions.wake(TV, true)));
        assertEquals(1, family.closed.get());
        assertEquals(List.of(), family.pressed);
        assertFalse(reachable());
    }

    // --- out of time --------------------------------------------------------------------------------

    @Test
    public void aRequestThatWaitsBehindACommandEndsAtItsLimit() throws Exception {
        limits.turnOnMs = 200;
        CompletableFuture<Void> key = busyTv();
        CompletableFuture<TvStatus> wake = sessions.wake(TV, true);
        assertEquals(TvError.EXPIRED, code(wake));
        assertFalse("the command still holds the TV", key.isDone());
        family.keys.countDown();
        assertEquals("ok", code(key));
        assertEquals("ok", code(key()));
        assertEquals(0, packets.get());
        assertEquals(List.of("OK", "OK"), family.pressed);
    }

    @Test
    public void aFullQueueAnswersThatNothingWasSent() throws Exception {
        busyTv();
        for (int i = 0; i < limits.queue; i++) {
            sessions.wake(TV, false);
        }
        assertEquals(TvError.BUSY, code(sessions.wake(TV, true)));
        assertEquals(0, packets.get());
    }

    @Test
    public void noPacketLeavesWhenTheFirstQuestionTakesAllTheTime() throws Exception {
        assertEquals("ok", code(key()));
        // The question that every open session gets is over before the one of the request.
        until(() -> family.looks.get() == 1);
        family.whenLooked = () -> now.addAndGet(limits.turnOnMs);
        assertEquals(TvError.EXPIRED, code(sessions.wake(TV, true)));
        assertEquals(0, packets.get());
        assertEquals(List.of("OK"), family.pressed);
        assertTrue("the session was there before", reachable());
    }

    /** "Expired" would make the page ask the PC, whose press could turn the TV off again. */
    @Test
    public void aRequestThatRunsUntilItsLimitIsUncertain() throws Exception {
        CompletableFuture<TvStatus> wake = settling();
        now.addAndGet(limits.turnOnMs);
        assertEquals(TvError.UNCERTAIN, code(wake));
        assertEquals(List.of(), family.pressed);
    }

    // --- the session it leaves ----------------------------------------------------------------------

    @Test
    public void theSessionOfARequestThatRanOutOfTimeIsClosed() throws Exception {
        CompletableFuture<TvStatus> wake = settling();
        assertTrue(reachable());
        now.addAndGet(limits.turnOnMs);
        code(wake);
        assertEquals(1, family.closed.get());
        assertFalse(reachable());
    }

    @Test
    public void theRemoteThatWasOpenBeforeStaysOpen() throws Exception {
        assertEquals("ok", code(sessions.wake(TV, false)));
        CompletableFuture<TvStatus> wake = settling();
        now.addAndGet(limits.turnOnMs);
        assertEquals(TvError.UNCERTAIN, code(wake));
        assertEquals(0, family.closed.get());
        assertTrue(reachable());
    }

    @Test
    public void theRemoteThatWaitsForTheTvKeepsTheSession() throws Exception {
        CompletableFuture<TvStatus> wake = settling();
        CompletableFuture<TvStatus> remote = sessions.wake(TV, false);
        now.addAndGet(limits.turnOnMs);
        assertEquals(TvError.UNCERTAIN, code(wake));
        assertTrue(remote.get(5, TimeUnit.SECONDS).reachable);
        assertEquals(1, family.opened.get());
        assertEquals(0, family.closed.get());
    }

    @Test
    public void theSessionOfATvThatTurnedOnStaysOpen() throws Exception {
        CompletableFuture<TvStatus> wake = settling();
        family.power = TvLook.ON;
        assertEquals("on", wake.get(5, TimeUnit.SECONDS).turnOn);
        assertEquals(0, family.closed.get());
        assertTrue(reachable());
    }
}
