package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.os.SystemClock;
import br.uniover.app.tv.core.AcceptNotice;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.SealedFile;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvPairing;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** Pairing a TV that is already in the list. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungPairAgainTest {

    private static final String OTHER_DEVICE = "\"duid\":\"uuid:0a1b2c3d-0000-4000-8000-000000000002\",";
    private static final String WITH_TOKEN = "&token=" + FakeSamsungTv.TOKEN + " ";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private SamsungBench bench;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    /** From here on a new phone gets the question, and nobody answers it. */
    private void onlyTheTokenPasses() {
        bench.accepts();
        bench.tv.allow = FakeSamsungTv.Allow.SILENCE;
        bench.limits.pairWaitMs = 5_000;
    }

    /** The TV gives up at once on the first opening, and knows the token at the next one. */
    private void aTimeoutLeavesTheTokenInUse() {
        bench.answers(FakeSamsungTv.Allow.GIVE_UP);
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals("no second question right away", TvError.UNREACHABLE, bench.result());
        assertEquals(1, bench.openings());
        SystemClock.sleep(bench.options.gaveUpRestMs);
        bench.accepts();
        assertEquals("open", bench.result());
        assertEquals(2, bench.openings());
    }

    @Test
    public void automaticPowerOffReportsTheWaitForASavedTv() {
        bench.silence();
        var messages = new ArrayList<String>();
        bench.options.notice = id -> {
            assertEquals(SamsungBench.ID, id);
            messages.add("pending");
            return result -> messages.add(result.name());
        };
        assertThrows(TvError.class, () -> bench.power().off(SamsungBench.ID, () -> {}));
        assertEquals(List.of("pending", "NO_ANSWER"), messages);
    }

    @Test
    public void aSilentTvInStandbyIsNotAskingForPermission() {
        bench.silence();
        bench.tv.power = "standby";
        var asked = new ArrayList<String>();
        bench.options.notice = id -> {
            asked.add(id);
            return result -> {};
        };
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(List.of(), asked);
    }

    @Test
    public void aTimeoutOfATvThatIsOnIsNotAVerdict() {
        var results = new ArrayList<AcceptNotice.Result>();
        bench.options.notice = id -> results::add;
        aTimeoutLeavesTheTokenInUse();
        assertEquals(List.of(AcceptNotice.Result.NO_ANSWER), results);
    }

    @Test
    public void aTimeoutOfATvThatTellsNoPowerIsNotAVerdict() {
        bench.tv.power = "";
        aTimeoutLeavesTheTokenInUse();
    }

    private PairedTv renewed() throws TvError {
        return bench.tvs.get(SamsungBench.ID);
    }

    @Test
    public void withOneOtherTvOfTheSameKindOnNoQuestionIsAskedOnIt() throws Exception {
        bench.tv.identity = OTHER_DEVICE;
        PairedTv old = renewed();
        assertEquals(TvError.ANOTHER_TV, assertThrows(TvError.class, () -> bench.family.pair(SamsungBench.HERE, old)).code);
        assertEquals("the channel, which asks, never opened", 0, bench.openings());
    }

    @Test
    public void theSameTvWithANewCertificateIsPairedAgain() throws Exception {
        try (FakeSamsungTv reset = new FakeSamsungTv(FakeSamsungTv.keys(new File(folder.getRoot(), "reset")))) {
            reset.ports(bench.options);
            try (TvPairing pairing = bench.family.pair(SamsungBench.HERE, renewed())) {
                String before = renewed().data().get(PairedTv.CERTIFICATE);
                assertNotEquals(before, pairing.finish(null).data().get(PairedTv.CERTIFICATE));
            }
        }
    }

    @Test
    public void withoutAnIdentityOnEitherSideThePairingGoesOn() throws Exception {
        PairedTv unknown = renewed().without(SamsungFamily.DEVICE);
        bench.family.pair(SamsungBench.HERE, unknown).close();
        bench.tv.identity = "";
        bench.family.pair(SamsungBench.HERE, renewed()).close();
        assertNotNull(bench.opening());
        assertNotNull(bench.opening());
    }

    @Test
    public void aLongRestStoredByAnOlderVersionIsNotARefusal() throws Exception {
        String certificate = renewed().data().get(PairedTv.CERTIFICATE);
        String line = certificate + " " + bench.options.date.getAsLong() + " 0\n";
        new SealedFile(new File(folder.getRoot(), "tv-samsung-pair-again"), bench.vault)
            .write(line.getBytes(StandardCharsets.US_ASCII));
        bench.restart();
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals("the rest goes on", 0, bench.openings());
        assertTrue(bench.family.permission(renewed()).contains(FakeSamsungTv.TOKEN));
        SystemClock.sleep(bench.options.unansweredRestMs);
        assertEquals("open", bench.result());
    }

    @Test
    public void aTvInItsLongRestIsNotLookedForAtAnotherAddress() throws Exception {
        aLongRestEnded();
        assertEquals(TvError.UNREACHABLE, bench.result());
        // Nobody answers at this address, which alone would start a search.
        PairedTv away = renewed().withAddress("192.0.2.1");
        assertFalse(bench.family.mayHaveMoved(away));
        SystemClock.sleep(bench.options.unansweredRestMs);
        assertTrue(bench.family.mayHaveMoved(away));
    }

    /** Nothing is tried before {@code rest}, also after a restart; then the token is tried exactly once. */
    private void assertOneTryAfter(long rest, FakeSamsungTv.Allow answer) throws Exception {
        int before = bench.openings();
        bench.restart();
        SystemClock.sleep(rest - 1_000);
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals("nothing is asked during the rest", before, bench.openings());
        SystemClock.sleep(1_000);
        bench.answers(answer);
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals("one try", before + 1, bench.openings());
    }

    @Test
    public void threeSilencesRestAndThenTheTokenIsTriedAgain() throws Exception {
        bench.silence();
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(TvError.UNREACHABLE, bench.result());
        SystemClock.sleep(bench.options.silentRestMs[1]);
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertOneTryAfter(bench.options.unansweredRestMs, FakeSamsungTv.Allow.SILENCE);
        SystemClock.sleep(bench.options.unansweredRestMs);
        bench.accepts();
        assertEquals("open", bench.result());
    }

    @Test
    public void threeTimeoutsInARowRestLong() throws Exception {
        bench.answers(FakeSamsungTv.Allow.GIVE_UP);
        for (int i = 1; i < bench.options.silentOpenings; i++) {
            assertEquals(TvError.UNREACHABLE, bench.result());
            SystemClock.sleep(bench.options.gaveUpRestMs);
        }
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertOneTryAfter(bench.options.unansweredRestMs, FakeSamsungTv.Allow.GIVE_UP);
    }

    /** The TV is on, does not answer, and its long rest just ended. */
    private void aLongRestEnded() {
        bench.silence();
        bench.options.silentOpenings = 1;
        assertEquals(TvError.UNREACHABLE, bench.result());
        SystemClock.sleep(bench.options.unansweredRestMs);
        bench.tv.openings.clear();
    }

    /**
     * Opens the TV, and once more while the first opening waits for the answer. {@code then} runs after the second one had
     * a second to reach the TV. The result of both.
     */
    private List<String> openTwice(Runnable then) throws Exception {
        var second = new CompletableFuture<String>();
        var first = new AtomicBoolean(true);
        bench.options.notice = id -> {
            if (first.getAndSet(false)) {
                Thread other = new Thread(() -> second.complete(bench.result()));
                other.setDaemon(true);
                other.start();
                try {
                    other.join(1_000);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                assertEquals("one question at a time", 1, bench.openings());
                then.run();
            }
            return result -> {};
        };
        return List.of(bench.result(), second.get(20, TimeUnit.SECONDS));
    }

    @Test
    public void twoOpeningsAfterARestAskTheTvOnce() throws Exception {
        aLongRestEnded();
        assertEquals(List.of(TvError.UNREACHABLE, TvError.UNREACHABLE), openTwice(() -> {}));
        assertEquals("the second one got the result of the first", 1, bench.openings());
    }

    @Test
    public void anOpeningThatWaitedFollowsAnAccept() throws Exception {
        aLongRestEnded();
        List<String> results = openTwice(() -> {
            bench.accepts();
            try {
                bench.tv.accept();
            } catch (IOException e) {
                throw new AssertionError(e);
            }
        });
        assertEquals(List.of("open", "open"), results);
        assertEquals(2, bench.openings());
    }

    @Test
    public void oneRefusalIsTriedOnceMoreAfterTheRest() throws Exception {
        bench.answers(FakeSamsungTv.Allow.REFUSE);
        assertEquals(TvError.NOT_PAIRED, bench.result());
        bench.accepts();
        int before = bench.openings();
        assertEquals(TvError.NOT_PAIRED, bench.result());
        assertEquals("never twice in a row", before, bench.openings());
        bench.restart();
        SystemClock.sleep(bench.options.unansweredRestMs);
        bench.dateAhead = bench.options.unansweredRestMs;
        assertEquals("open", bench.result());
    }

    @Test
    public void twoRefusalsStayUntilAPairingFromThePhone() throws Exception {
        bench.answers(FakeSamsungTv.Allow.REFUSE);
        assertEquals(TvError.NOT_PAIRED, bench.result());
        SystemClock.sleep(bench.options.unansweredRestMs);
        bench.dateAhead = bench.options.unansweredRestMs;
        assertEquals(TvError.NOT_PAIRED, bench.result());
        int before = bench.openings();
        bench.restart();
        SystemClock.sleep(TimeUnit.DAYS.toMillis(365));
        bench.dateAhead = TimeUnit.DAYS.toMillis(365);
        bench.accepts();
        assertEquals(TvError.NOT_PAIRED, bench.result());
        assertEquals("nothing is asked on its own", before, bench.openings());
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            pairing.finish(null);
        }
        assertEquals("open", bench.result());
    }

    @Test
    public void aRefusalWhilePairingAgainStaysToo() throws Exception {
        bench.answers(FakeSamsungTv.Allow.REFUSE);
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            assertEquals(TvError.REFUSED_AT_ONCE, assertThrows(TvError.class, () -> pairing.finish(null)).code);
        }
        bench.openings();
        bench.accepts();
        assertEquals(TvError.NOT_PAIRED, bench.result());
    }

    @Test
    public void theLongRestFollowsTheDate() {
        bench.answers(FakeSamsungTv.Allow.GIVE_UP);
        for (int i = 1; i < bench.options.silentOpenings; i++) {
            assertEquals(TvError.UNREACHABLE, bench.result());
            SystemClock.sleep(bench.options.gaveUpRestMs);
        }
        assertEquals(TvError.UNREACHABLE, bench.result());
        bench.dateAhead = bench.options.unansweredRestMs;
        bench.accepts();
        assertEquals("open", bench.result());
    }

    @Test
    public void aTvLeftByAnOlderVersionGetsANewTry() throws Exception {
        String certificate = bench.tvs.get(SamsungBench.ID).data().get(PairedTv.CERTIFICATE);
        new SealedFile(new File(folder.getRoot(), "tv-samsung-pair-again"), bench.vault)
            .write(certificate.getBytes(StandardCharsets.US_ASCII));
        bench.restart();
        assertEquals("open", bench.result());
        // And it left the list: one silence later it is only resting.
        bench.silence();
        assertEquals(TvError.UNREACHABLE, bench.result());
        bench.restart();
        bench.accepts();
        assertEquals("open", bench.result());
    }

    @Test
    public void aTvThatStillKnowsThePhoneAsksNothing() throws Exception {
        bench.answers(FakeSamsungTv.Allow.REFUSE);
        assertEquals(TvError.NOT_PAIRED, bench.result());
        bench.opening();
        onlyTheTokenPasses();
        assertEquals(TvError.NOT_PAIRED, bench.result());
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            assertEquals(FakeSamsungTv.TOKEN, pairing.finish(null).data().get(SamsungFamily.TOKEN));
        }
        assertTrue(bench.opening().contains(WITH_TOKEN));
        assertEquals("one connection was enough", 0, bench.openings());
        assertEquals("open", bench.result());
    }

    @Test
    public void theTokenStaysWhenTheTvGivesNoOther() throws Exception {
        onlyTheTokenPasses();
        bench.tv.givenToken = "";
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            assertEquals(FakeSamsungTv.TOKEN, pairing.finish(null).data().get(SamsungFamily.TOKEN));
        }
    }

    @Test
    public void anotherCertificateIsAskedWithoutTheToken() throws Exception {
        try (FakeSamsungTv other = new FakeSamsungTv(FakeSamsungTv.keys(new File(folder.getRoot(), "other")))) {
            other.ports(bench.options);
            try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
                PairedTv accepted = pairing.finish(null);
                String before = bench.tvs.get(SamsungBench.ID).data().get(PairedTv.CERTIFICATE);
                assertFalse(before.equals(accepted.data().get(PairedTv.CERTIFICATE)));
            }
            assertFalse(other.openings.poll(5, TimeUnit.SECONDS).contains("token="));
            assertEquals(0, other.openings.size());
        }
    }

    @Test
    public void anotherDeviceIsAskedWithoutTheToken() throws Exception {
        bench.tv.identity = OTHER_DEVICE;
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            pairing.finish(null);
        }
        assertFalse(bench.opening().contains("token="));
    }

    @Test
    public void aTvThatTurnsTheTokenDownIsAskedAnew() throws Exception {
        bench.answers(FakeSamsungTv.Allow.SILENCE);
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            assertTrue(bench.opening().contains(WITH_TOKEN));
            // The pong proves that the TV is done with what it says at the start of this connection.
            do {
                try {
                    bench.tv.frame(0x89, "read");
                } catch (IOException e) {
                    // The fake still has only the connection before this one.
                }
            } while (bench.tv.pongs.poll(50, TimeUnit.MILLISECONDS) == null);
            bench.tv.allow = FakeSamsungTv.Allow.ACCEPT;
            bench.tv.givenToken = "50607080";
            bench.tv.say("{\"event\":\"ms.channel.unauthorized\"}");
            assertEquals("50607080", pairing.finish(null).data().get(SamsungFamily.TOKEN));
        }
        assertFalse(bench.opening().contains("token="));
    }

    @Test
    public void aTvPairedBeforeItsIdWasKeptGetsItsTokenFirst() throws Exception {
        bench.tvs.put(renewed().without(SamsungFamily.DEVICE));
        onlyTheTokenPasses();
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            assertEquals(FakeSamsungTv.TOKEN, pairing.finish(null).data().get(SamsungFamily.TOKEN));
        }
        assertTrue(bench.opening().contains(WITH_TOKEN));
        assertEquals(0, bench.openings());
    }

    @Test
    public void theRenewedTvGetsItsTokenFirstAtANewAddress() throws Exception {
        bench.tvs.put(renewed().withAddress("192.0.2.1").without(SamsungFamily.DEVICE));
        onlyTheTokenPasses();
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE, renewed())) {
            pairing.finish(null);
        }
        assertTrue(bench.opening().contains(WITH_TOKEN));
    }

    @Test
    public void aFailedPairingLeavesTheSavedTvAsItWas() throws Exception {
        Object before = renewed().data();
        for (FakeSamsungTv.Allow answer : List.of(FakeSamsungTv.Allow.CUT, FakeSamsungTv.Allow.GIVE_UP)) {
            bench.answers(answer);
            try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
                assertThrows(TvError.class, () -> pairing.finish(null));
            }
            assertEquals(before, renewed().data());
            bench.accepts();
            assertEquals(answer.name(), "open", bench.result());
        }
    }

    @Test
    public void aTvInStandbyIsNotWaitedFor() throws Exception {
        bench.tv.power = "standby";
        bench.silence();
        assertEquals(TvError.TV_OFF, assertThrows(TvError.class, () -> bench.family.pair(SamsungBench.HERE)).code);
        PairedTv saved = renewed();
        bench.tvs.remove(SamsungBench.ID);
        assertEquals(TvError.TV_OFF, assertThrows(TvError.class, () -> bench.family.pair(SamsungBench.HERE)).code);
        bench.tvs.put(saved);
        bench.accepts();
        try (TvPairing pairing = bench.family.pair(SamsungBench.HERE)) {
            assertEquals("its token still passes", FakeSamsungTv.TOKEN, pairing.finish(null).data().get(SamsungFamily.TOKEN));
        }
    }

    @Test
    public void aTvThatThisPhoneJustTurnedOnIsAskedWhileItStillSaysOff() throws Exception {
        bench.tv.power = "standby";
        bench.silence();
        bench.family.powerOnPresses.put(SamsungBench.HERE, System.nanoTime());
        bench.family.pair(SamsungBench.HERE).close();
    }

    @Test
    public void aTvThatWakesWithTheConnectionIsAsked() throws Exception {
        bench.tv.power = "standby";
        bench.silence();
        var asked = new AtomicBoolean();
        bench.whenAsked = () -> bench.tv.power = asked.getAndSet(true) ? "on" : "standby";
        bench.family.pair(SamsungBench.HERE).close();
    }

    @Test
    public void aPairingGivenUpAsksNothingAnew() throws Exception {
        bench.answers(FakeSamsungTv.Allow.SILENCE);
        TvPairing pairing = bench.family.pair(SamsungBench.HERE);
        bench.opening();
        pairing.close();
        assertEquals(TvError.PAIR_CLOSED, assertThrows(TvError.class, () -> pairing.finish(null)).code);
        assertEquals(0, bench.openings());
    }
}
