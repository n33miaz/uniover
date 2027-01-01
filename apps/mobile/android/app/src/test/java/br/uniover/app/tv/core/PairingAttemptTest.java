package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PairingAttemptTest {

    private static final String CODE = "A3F09C";
    private static final String MISTYPED = "000000";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final ScriptedFamily family = new ScriptedFamily();
    private final TvLimits limits = new TvLimits();
    private final BlockingQueue<String> events = new LinkedBlockingQueue<>();
    private final LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
    private PairedTvs tvs;
    private TvSessions sessions;

    /** A family whose pairing does what the test says, at the moment the test says. */
    private static final class ScriptedFamily extends FakeFamily {

        volatile TvError pairError;
        volatile RuntimeException pairCrash;
        volatile TvError finishError;
        volatile RuntimeException finishCrash;
        /** Runs inside {@code pair} and {@code finish}, while the attempt is waiting for the TV. */
        volatile Runnable whilePairing = () -> {};

        volatile Runnable whileFinishing = () -> {};
        final CountDownLatch closed = new CountDownLatch(1);

        @Override
        public TvPairing pair(InetAddress address) {
            whilePairing.run();
            if (pairError != null) {
                throw sneaky(pairError);
            }
            if (pairCrash != null) {
                throw pairCrash;
            }
            TvPairing real = super.pair(address);
            return new TvPairing() {
                @Override
                public Method method() {
                    return real.method();
                }

                @Override
                public boolean matches(String code) throws TvError {
                    return real.matches(code);
                }

                @Override
                public PairedTv finish(String code) throws TvError {
                    whileFinishing.run();
                    if (finishError != null) {
                        throw finishError;
                    }
                    if (finishCrash != null) {
                        throw finishCrash;
                    }
                    return real.finish(code);
                }

                @Override
                public void close() {
                    real.close();
                    closed.countDown();
                }
            };
        }

        /** {@code pair} declares no checked exception, and the code under test catches {@link TvError} there. */
        @SuppressWarnings("unchecked")
        private static <E extends Throwable> RuntimeException sneaky(Throwable error) throws E {
            throw (E) error;
        }
    }

    @Before
    public void setUp() {
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        limits.wakePorts = new int[0];
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            new NetworkAccess() {
                @Override
                public LocalNetwork current() {
                    return network;
                }

                @Override
                public void bind(Socket socket) {}

                @Override
                public void bind(DatagramSocket socket) {}
            },
            address -> AddressRules.allows(address, network),
            limits,
            () -> 1_000_000L,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {
                    events.add(id + ":" + phase + ":" + error);
                }
            }
        );
    }

    @After
    public void tearDown() {
        sessions.close();
    }

    private PairingAttempt attempt() {
        TvSessions.Seen seen = new TvSessions.Seen("android", AddressRulesTest.ip("192.168.40.50"), "Sala", 0);
        return new PairingAttempt(sessions, "found-1", seen, family, null);
    }

    private static String outcome(CompletableFuture<?> answer) throws Exception {
        try {
            answer.get(5, TimeUnit.SECONDS);
            return "ok";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private String finish(PairingAttempt attempt, String code) throws Exception {
        CompletableFuture<PairedTv> answer = new CompletableFuture<>();
        attempt.finish(code, answer);
        return outcome(answer);
    }

    private void awaitClosed() throws InterruptedException {
        assertTrue("the pairing was not closed", family.closed.await(5, TimeUnit.SECONDS));
    }

    private String found() throws Exception {
        return sessions.discover(null).get(5, TimeUnit.SECONDS).get(0).id();
    }

    @Test
    public void waitsForTheCodeAndKeepsTheTvWhenItIsAccepted() throws Exception {
        PairingAttempt attempt = attempt();
        assertFalse(attempt.waitsCode());
        attempt.start();
        assertEquals(TvPairing.Method.CODE, attempt.started.get(5, TimeUnit.SECONDS));
        assertTrue(attempt.waitsCode());

        assertEquals("ok", finish(attempt, CODE));
        assertEquals(1, tvs.all().size());
        awaitClosed();
    }

    @Test
    public void anAttemptGivenUpBeforeItStartsClosesThePairing() throws Exception {
        PairingAttempt attempt = attempt();
        attempt.giveUp(TvError.CANCELLED);
        attempt.start();
        assertEquals(TvError.CANCELLED, outcome(attempt.started));
        assertFalse(attempt.waitsCode());
        awaitClosed();
    }

    @Test
    public void anAttemptGivenUpWhileTheTvIsAskedClosesThePairing() throws Exception {
        PairingAttempt attempt = attempt();
        family.whilePairing = () -> attempt.giveUp(TvError.PAIR_CLOSED);
        attempt.start();
        assertEquals(TvError.PAIR_CLOSED, outcome(attempt.started));
        assertFalse(attempt.waitsCode());
        awaitClosed();
    }

    @Test
    public void givingUpTwiceKeepsTheLastReason() throws Exception {
        PairingAttempt attempt = attempt();
        attempt.giveUp(TvError.CANCELLED);
        attempt.giveUp(TvError.PAIR_CLOSED);
        attempt.start();
        assertEquals(TvError.PAIR_CLOSED, outcome(attempt.started));
    }

    @Test
    public void tellsWhyTheTvDidNotStartThePairing() throws Exception {
        family.pairError = new TvError(TvError.UNREACHABLE);
        PairingAttempt refused = attempt();
        refused.start();
        assertEquals(TvError.UNREACHABLE, outcome(refused.started));
        assertFalse(refused.waitsCode());

        family.pairError = null;
        family.pairCrash = new IllegalStateException("synthetic");
        PairingAttempt crashed = attempt();
        crashed.start();
        assertEquals(TvError.FAILED, outcome(crashed.started));
        assertFalse(crashed.waitsCode());
    }

    @Test
    public void tellsWhyTheCodeWasNotAcceptedAndKeepsNothing() throws Exception {
        PairingAttempt attempt = attempt();
        attempt.start();
        assertEquals(TvError.WRONG_CODE, finish(attempt, "000000"));
        assertTrue(tvs.all().isEmpty());
        awaitClosed();
    }

    @Test
    public void aCrashWhileFinishingIsAFailure() throws Exception {
        family.finishCrash = new IllegalStateException("synthetic");
        PairingAttempt attempt = attempt();
        attempt.start();
        assertEquals(TvError.FAILED, finish(attempt, CODE));
        assertTrue(tvs.all().isEmpty());
        awaitClosed();
    }

    @Test
    public void theReasonForGivingUpReplacesTheErrorOfTheTv() throws Exception {
        PairingAttempt attempt = attempt();
        family.finishError = new TvError(TvError.UNREACHABLE);
        family.whileFinishing = () -> attempt.giveUp(TvError.CANCELLED);
        attempt.start();
        assertEquals(TvError.CANCELLED, finish(attempt, CODE));
        assertTrue(tvs.all().isEmpty());
    }

    @Test
    public void aCancelOfAnotherTvLeavesThePairingOpen() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        sessions.pairCancel("another");
        assertEquals("ok", outcome(sessions.pairFinish(id, CODE)));
    }

    @Test
    public void aCancelledPairingCannotBeFinishedEvenWhenCancelledTwice() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        sessions.pairCancel(id);
        sessions.pairCancel(id);
        awaitClosed();
        assertEquals(TvError.PAIR_CLOSED, outcome(sessions.pairFinish(id, CODE)));
        assertTrue(tvs.all().isEmpty());
    }

    @Test
    public void aPairingIsFinishedOnlyOnce() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        CountDownLatch release = new CountDownLatch(1);
        family.whileFinishing = () -> await(release);
        CompletableFuture<PairedTv> first = sessions.pairFinish(id, CODE);
        assertEquals(TvError.PAIR_CLOSED, outcome(sessions.pairFinish(id, CODE)));
        release.countDown();
        assertEquals("ok", outcome(first));
        assertEquals(1, tvs.all().size());
    }

    @Test
    public void aMistypedCodeKeepsTheSameConnectionForTheRightOne() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        assertEquals(TvError.CODE_MISMATCH, outcome(sessions.pairFinish(id, MISTYPED, true)));
        assertEquals(TvError.CODE_MISMATCH, outcome(sessions.pairFinish(id, MISTYPED, true)));
        assertEquals(0, family.pairingsClosed);
        assertEquals("ok", outcome(sessions.pairFinish(id, CODE, true)));
        assertEquals(1, family.pairings);
        assertEquals(1, tvs.all().size());
        awaitClosed();
    }

    @Test
    public void theThirdMistypedCodeEndsThePairing() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        assertEquals(TvError.CODE_MISMATCH, outcome(sessions.pairFinish(id, MISTYPED, true)));
        assertEquals(TvError.CODE_MISMATCH, outcome(sessions.pairFinish(id, MISTYPED, true)));
        assertEquals(TvError.WRONG_CODE, outcome(sessions.pairFinish(id, MISTYPED, true)));
        awaitClosed();
        assertEquals(TvError.PAIR_CLOSED, outcome(sessions.pairFinish(id, CODE, true)));
        assertTrue(tvs.all().isEmpty());
    }

    @Test
    public void aCodeTheTvRefusesEndsThePairingEvenWithTriesLeft() throws Exception {
        family.finishError = new TvError(TvError.WRONG_CODE);
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        assertEquals(TvError.WRONG_CODE, outcome(sessions.pairFinish(id, CODE, true)));
        awaitClosed();
        assertEquals(TvError.PAIR_CLOSED, outcome(sessions.pairFinish(id, CODE, true)));
    }

    @Test
    public void withoutTheOptionAMistypedCodeEndsThePairing() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        assertEquals(TvError.WRONG_CODE, outcome(sessions.pairFinish(id, MISTYPED, false)));
        awaitClosed();
        assertEquals(TvError.PAIR_CLOSED, outcome(sessions.pairFinish(id, CODE, true)));
    }

    @Test
    public void leavingAfterAMistypedCodeTakesTheCodeOffTheTv() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        assertEquals(TvError.CODE_MISMATCH, outcome(sessions.pairFinish(id, MISTYPED, true)));
        sessions.pairCancel(id);
        awaitClosed();
        assertEquals(TvError.PAIR_CLOSED, outcome(sessions.pairFinish(id, CODE, true)));
    }

    @Test
    public void aPairingThatWaitsTooLongExpires() throws Exception {
        limits.pairWaitMs = 1;
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        awaitClosed();
        assertEquals(TvError.PAIR_CLOSED, outcome(sessions.pairFinish(id, CODE)));
    }

    @Test
    public void theExpiryOfAReplacedPairingLeavesTheNewOneOpen() throws Exception {
        String id = found();
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        sessions.expire(attempt());
        sessions.drop(attempt());
        assertEquals("ok", outcome(sessions.pairFinish(id, CODE)));
    }

    @Test
    public void tellsByEventThatTheTvRefused() throws Exception {
        family.method = TvPairing.Method.ALLOW;
        family.finishError = new TvError(TvError.NOT_PAIRED);
        PairingAttempt attempt = attempt();
        attempt.start();
        assertEquals(TvPairing.Method.ALLOW, attempt.started.get(5, TimeUnit.SECONDS));
        assertEquals("found-1:failed:" + TvError.NOT_PAIRED, events.poll(5, TimeUnit.SECONDS));
        assertFalse(attempt.waitsCode());
        assertTrue(tvs.all().isEmpty());
    }

    @Test
    public void tellsByEventThatTheQuestionOnTheTvExpired() throws Exception {
        family.method = TvPairing.Method.ALLOW;
        String id = found();
        // Set after the search, which waits on the same gate.
        family.gate = new CountDownLatch(1);
        limits.pairWaitMs = 1;
        sessions.pairStart(id).get(5, TimeUnit.SECONDS);
        assertEquals(id + ":failed:" + TvError.PAIR_CLOSED, events.poll(5, TimeUnit.SECONDS));
        assertTrue(tvs.all().isEmpty());
    }

    private static void await(CountDownLatch latch) {
        try {
            assertTrue(latch.await(5, TimeUnit.SECONDS));
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
    }
}
