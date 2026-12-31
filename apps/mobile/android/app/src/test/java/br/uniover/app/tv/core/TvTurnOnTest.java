package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Socket;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** {@link TvTurnOn} on a lane that the test drives step by step. The whole path is in TvWakeTest and TvWakeEndTest. */
public class TvTurnOnTest {

    private static final String TV = "tv";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    /** The time only moves when a test moves it. */
    private final AtomicLong now = new AtomicLong(1_000_000);
    private final TvLimits limits = new TvLimits();
    private final AtomicInteger packets = new AtomicInteger();
    private final FakeLane lane = new FakeLane();
    private PairedTvs tvs;
    private TvSessions sessions;
    private TvTurnOn turnOn;
    private TimeLeft left;

    private interface Step {
        void run() throws Exception;
    }

    /** Keeps the request until the test runs it, and answers what the test says. */
    private final class FakeLane implements TvTurnOn.Host {

        final List<Runnable> queue = new ArrayList<>();
        final List<Runnable> removed = new ArrayList<>();
        /** What the TV says at the end of each wait, in order. */
        final Deque<TvLook> looks = new ArrayDeque<>();
        /** What each wait was told that the TV had said. */
        final List<TvLook> known = new ArrayList<>();
        final AtomicInteger turn = new AtomicInteger();
        boolean full;
        boolean open;
        boolean onlyForTheRequest = true;
        int presses;
        int started;
        int finished;
        int closed;
        TvError openError;
        TvError pressError;
        Step whileQueued = () -> {};
        Step whileOpening = () -> {};
        Step whilePressing = () -> {};
        Step whileAwaited = () -> {};

        /** Runs what waits, on the thread of the test. */
        void run() {
            List.copyOf(queue).forEach(Runnable::run);
            queue.clear();
        }

        @Override
        public int takeOver() {
            return turn.incrementAndGet();
        }

        @Override
        public boolean turnedSince(int asked) {
            return turn.get() != asked;
        }

        @Override
        public void execute(TvSessions.Task<?> task) throws TvError {
            if (full) {
                throw new TvError(TvError.BUSY);
            }
            queue.add(task);
            step(whileQueued);
        }

        @Override
        public void remove(Runnable task) {
            queue.remove(task);
            removed.add(task);
        }

        @Override
        public void started(int asked, TimeLeft left) {
            started++;
        }

        @Override
        public void finished() {
            finished++;
        }

        @Override
        public boolean rest() {
            return false;
        }

        @Override
        public TvLook awaitOn(long ms, TvLook known, TimeLeft left) {
            this.known.add(known);
            step(whileAwaited);
            return looks.remove();
        }

        @Override
        public boolean isOpen() {
            return open;
        }

        @Override
        public TvStatus status() {
            return new TvStatus(open, false, TvState.UNKNOWN, null);
        }

        @Override
        public TvLook askPower(TimeLeft left) {
            return TvLook.ON;
        }

        @Override
        public TvLink open(TimeLeft left) throws TvError {
            step(whileOpening);
            if (openError != null) {
                throw openError;
            }
            open = true;
            return null;
        }

        @Override
        public TvLink ensureOpen(TvError failed, TimeLeft left) throws TvError {
            return open ? null : open(left);
        }

        @Override
        public boolean findAgain(TvError why, TimeLeft left) {
            return false;
        }

        @Override
        public void pressPower(TimeLeft left) throws TvError {
            presses++;
            step(whilePressing);
            if (pressError != null) {
                throw pressError;
            }
        }

        @Override
        public boolean openedOnlyFor(TimeLeft left) {
            return onlyForTheRequest;
        }

        @Override
        public void closeLink() {
            open = false;
            closed++;
        }
    }

    private static void step(Step step) {
        try {
            step.run();
        } catch (Exception e) {
            throw new AssertionError(e);
        }
    }

    @Before
    public void setUp() throws Exception {
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        pairedWith("02:00:5E:10:20:30");
        FakeFamily family = new FakeFamily();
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
        // One socket for each wake packet, whatever the number of addresses it goes to.
        sessions.wakeSockets = () -> {
            packets.incrementAndGet();
            return new DatagramSocket() {
                @Override
                public void send(DatagramPacket packet) {}
            };
        };
        turnOn = new TvTurnOn(sessions, TV, family, lane);
        left = new TimeLeft(now::get, now.get() + limits.turnOnMs);
    }

    @After
    public void tearDown() {
        sessions.close();
    }

    private void pairedWith(String mac) throws TvError {
        tvs.put(new PairedTv(TV, "android", "Sala", "192.168.40.50", mac, Map.of()));
    }

    /** Asks and runs the request. */
    private CompletableFuture<TvStatus> request() throws TvError {
        CompletableFuture<TvStatus> answer = turnOn.turnOnWithin(left);
        lane.run();
        return answer;
    }

    /** What the lane does to the requests made so far, before it says that their turn is over. */
    private void cancel() {
        turnOn.cancelBefore(lane.turn.get() + 1);
    }

    private static String told(CompletableFuture<TvStatus> answer) throws Exception {
        return answer.get(5, TimeUnit.SECONDS).turnOn;
    }

    private static TvError error(CompletableFuture<TvStatus> answer) {
        return (TvError) assertThrows(ExecutionException.class, () -> answer.get(5, TimeUnit.SECONDS)).getCause();
    }

    private static void until(BooleanSupplier done) throws Exception {
        for (int i = 0; i < 500 && !done.getAsBoolean(); i++) {
            Thread.sleep(10);
        }
        assertTrue(done.getAsBoolean());
    }

    // --- success ------------------------------------------------------------------------------------

    @Test
    public void aTvThatTheWakePacketTurnsOnGetsNoButton() throws Exception {
        lane.looks.add(TvLook.ON);
        assertEquals("on", told(request()));
        assertEquals(1, packets.get());
        assertEquals(0, lane.presses);
        assertEquals(1, lane.started);
        assertEquals(1, lane.finished);
        assertEquals(0, lane.closed);
    }

    @Test
    public void whatTheTvSaidBeforeTheButtonIsForgotten() throws Exception {
        lane.looks.addAll(List.of(TvLook.STANDBY, TvLook.ON));
        assertEquals("on", told(request()));
        assertEquals(1, lane.presses);
        assertEquals(List.of(TvLook.NOTHING, TvLook.NOTHING), lane.known);
    }

    /** The key may have arrived, so the TV decides. */
    @Test
    public void aButtonOfUnknownResultLeavesTheAnswerToTheTv() throws Exception {
        lane.pressError = new TvError(TvError.UNCERTAIN);
        lane.looks.addAll(List.of(TvLook.STANDBY, TvLook.ON));
        assertEquals("on", told(request()));
        assertEquals("one press at most", 1, lane.presses);
    }

    @Test
    public void aTvThatSaysOnAsTheTimeEndsIsOnAndKeepsItsSession() throws Exception {
        lane.looks.add(TvLook.ON);
        lane.whileAwaited = () -> now.addAndGet(limits.turnOnMs);
        assertEquals("on", told(request()));
        assertTrue(left.ended());
        assertEquals(0, lane.closed);
    }

    @Test
    public void anAnsweredRequestLeavesNothingBehind() throws Exception {
        lane.looks.add(TvLook.ON);
        assertEquals("on", told(request()));
        assertTrue("its limit is not awaited", sessions.timer.getQueue().isEmpty());
        cancel();
        assertNull("nothing to cancel", left.why());
    }

    // --- refusal ------------------------------------------------------------------------------------

    @Test
    public void aFullLaneRefusesAndForgetsTheRequest() {
        lane.full = true;
        assertEquals(TvError.BUSY, assertThrows(TvError.class, () -> turnOn.turnOnWithin(left)).code);
        assertTrue(sessions.timer.getQueue().isEmpty());
        cancel();
        assertNull("nothing to cancel", left.why());
        assertEquals(0, packets.get());
    }

    /** These codes say that nothing was sent, and a packet was. */
    @Test
    public void aRefusalAfterThePacketIsUncertain() throws Exception {
        for (String code : List.of(TvError.BUSY, TvError.EXPIRED, TvError.HIDDEN)) {
            lane.openError = new TvError(code);
            assertEquals(code, TvError.UNCERTAIN, error(request()).code);
        }
        assertEquals(3, packets.get());
        assertEquals(3, lane.finished);
    }

    @Test
    public void aRefusedButtonIsTheAnswer() throws Exception {
        lane.pressError = new TvError(TvError.NOT_PAIRED);
        lane.looks.add(TvLook.STANDBY);
        assertSame(lane.pressError, error(request()));
        assertEquals("nothing is asked after it", 1, lane.known.size());
        assertEquals("the request still had time", 0, lane.closed);
    }

    @Test
    public void onlyASilentTvLacksTheHardwareAddress() throws Exception {
        pairedWith(null);
        lane.openError = new TvError(TvError.UNREACHABLE, false, true);
        assertEquals(TvError.NO_ADDRESS, error(request()).code);
        lane.openError = new TvError(TvError.UNREACHABLE, true, false);
        assertEquals("a device answered there", TvError.UNREACHABLE, error(request()).code);
        assertEquals(0, packets.get());
    }

    // --- out of time --------------------------------------------------------------------------------

    @Test
    public void aRequestThatWaitsLeavesTheQueueAtItsLimit() throws Exception {
        left = new TimeLeft(now::get, now.get() + 20);
        CompletableFuture<TvStatus> answer = turnOn.turnOnWithin(left);
        assertEquals(TvError.EXPIRED, error(answer).code);
        // The answer goes out just before the lane is told.
        sessions.timer.submit(() -> {}).get(5, TimeUnit.SECONDS);
        assertEquals(1, lane.removed.size());
        assertTrue(lane.queue.isEmpty());
        assertEquals(0, lane.started);
        assertEquals(0, packets.get());
    }

    @Test
    public void aRequestThatStartsTooLateAsksAndSendsNothing() throws Exception {
        lane.open = true;
        CompletableFuture<TvStatus> answer = turnOn.turnOnWithin(left);
        now.addAndGet(limits.turnOnMs);
        lane.run();
        assertEquals("not even the power of an open session", TvError.EXPIRED, error(answer).code);
        assertEquals(0, packets.get());
        assertEquals(1, lane.finished);
    }

    @Test
    public void timeThatEndsAfterTheButtonIsUncertainAndClosesTheSession() throws Exception {
        lane.looks.addAll(List.of(TvLook.STANDBY, TvLook.STANDBY));
        lane.whilePressing = () -> now.addAndGet(limits.turnOnMs);
        assertEquals(TvError.UNCERTAIN, error(request()).code);
        assertEquals(1, lane.presses);
        assertEquals(1, lane.closed);
    }

    // --- cancelled ----------------------------------------------------------------------------------

    @Test
    public void cancellingARequestThatWaitsTakesItOutOfTheQueue() throws Exception {
        CompletableFuture<TvStatus> answer = turnOn.turnOnWithin(left);
        cancel();
        assertEquals(TvError.CANCELLED, error(answer).code);
        assertEquals(1, lane.removed.size());
        assertTrue(lane.queue.isEmpty());
        assertEquals(0, lane.started);
        assertEquals(0, packets.get());
    }

    @Test
    public void onlyTheRequestsOfEarlierTurnsAreCancelled() throws Exception {
        // The next turn passes the largest number.
        lane.turn.set(Integer.MAX_VALUE - 1);
        CompletableFuture<TvStatus> answer = turnOn.turnOnWithin(left);
        turnOn.cancelBefore(lane.turn.get());
        assertFalse("its own turn", answer.isDone());
        turnOn.cancelBefore(lane.turn.get() + 1);
        assertEquals(TvError.CANCELLED, error(answer).code);
    }

    /** The other command came before the request could be told to end. */
    @Test
    public void aRequestOvertakenWhileItEntersTheQueueIsCancelled() throws Exception {
        lane.whileQueued = lane::takeOver;
        CompletableFuture<TvStatus> answer = turnOn.turnOnWithin(left);
        assertTrue(answer.isDone());
        assertEquals(TvError.CANCELLED, error(answer).code);
        assertTrue(lane.queue.isEmpty());
        assertEquals(0, packets.get());
    }

    @Test
    public void cancellingARequestThatRunsAnswersWhenItsWorkIsOver() throws Exception {
        CompletableFuture<TvStatus> answer = turnOn.turnOnWithin(left);
        lane.looks.addAll(List.of(TvLook.STANDBY, TvLook.STANDBY));
        lane.whilePressing = () -> {
            cancel();
            assertFalse(answer.isDone());
        };
        lane.run();
        assertEquals("a packet had left", TvError.UNCERTAIN, error(answer).code);
        assertTrue(lane.removed.isEmpty());
        assertEquals(1, lane.closed);
    }

    @Test
    public void aSessionThatSomebodyElseHasStaysOpen() throws Exception {
        lane.onlyForTheRequest = false;
        lane.looks.addAll(List.of(TvLook.STANDBY, TvLook.STANDBY));
        lane.whilePressing = this::cancel;
        assertEquals(TvError.UNCERTAIN, error(request()).code);
        assertEquals(0, lane.closed);
    }

    // --- the packet that is repeated ----------------------------------------------------------------

    /** The packet is repeated, and no more once {@code end} happened, although it would be time for another one. */
    private void repeatsUntil(Step end) throws Exception {
        now.addAndGet(limits.wakeRetryMs);
        until(() -> packets.get() == 2);
        end.run();
        noMorePackets();
    }

    /** The time only moves once the work that repeats the packet is over, so none is on its way. */
    private void noMorePackets() throws Exception {
        until(() -> ((ThreadPoolExecutor) sessions.pool).getCompletedTaskCount() == 1);
        now.addAndGet(limits.wakeRetryMs);
        assertEquals(2, packets.get());
    }

    @Test
    public void hidingTheAppStopsThePackets() throws Exception {
        lane.whileOpening = () -> repeatsUntil(() -> sessions.visible = false);
        lane.looks.add(TvLook.ON);
        assertEquals("on", told(request()));
    }

    @Test
    public void anotherCommandStopsThePackets() throws Exception {
        lane.whileOpening = () -> repeatsUntil(lane::takeOver);
        lane.looks.add(TvLook.ON);
        assertEquals("on", told(request()));
    }

    @Test
    public void cancellingStopsThePackets() throws Exception {
        lane.whileOpening = () -> repeatsUntil(this::cancel);
        lane.looks.addAll(List.of(TvLook.STANDBY, TvLook.STANDBY));
        assertEquals(TvError.UNCERTAIN, error(request()).code);
        assertEquals("no late key", 0, lane.presses);
    }

    @Test
    public void theButtonComesAfterTheLastPacket() throws Exception {
        lane.whilePressing = this::noMorePackets;
        lane.looks.addAll(List.of(TvLook.STANDBY, TvLook.ON));
        lane.whileAwaited = () -> {
            if (lane.presses == 0) {
                now.addAndGet(limits.wakeRetryMs);
                until(() -> packets.get() == 2);
            }
        };
        assertEquals("on", told(request()));
        assertEquals(1, lane.presses);
    }
}
