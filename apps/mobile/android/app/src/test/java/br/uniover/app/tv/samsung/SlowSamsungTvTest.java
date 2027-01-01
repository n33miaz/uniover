package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;

import android.os.SystemClock;
import br.uniover.app.tv.core.TvError;
import java.io.IOException;
import java.net.ServerSocket;
import java.util.concurrent.CompletableFuture;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** A TV that takes the connection and says nothing may only be slow. The clock of the rests is the one of the test. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SlowSamsungTvTest {

    private static final long REST = 60_000;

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

    @Test
    public void aSilentTvRestsAndStaysPaired() {
        bench.silence();
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(2, bench.openings());
        SystemClock.sleep(REST - 1);
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals("no connection during the rest", 2, bench.openings());
        SystemClock.sleep(1);
        bench.accepts();
        assertEquals("open", bench.result());
        assertEquals(3, bench.openings());
    }

    @Test
    public void nothingAboutASilenceIsStored() {
        bench.silence();
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(TvError.UNREACHABLE, bench.result());
        bench.restart();
        bench.accepts();
        assertEquals("open", bench.result());
    }

    @Test
    public void threeSilentOpeningsOfATvThatIsOnDoNotAskForAcceptance() {
        bench.silence();
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(TvError.UNREACHABLE, bench.result());
        SystemClock.sleep(REST);
        assertEquals(TvError.UNREACHABLE, bench.result());
        bench.accepts();
        bench.restart();
        SystemClock.sleep(REST);
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals("the long rest opens nothing", 3, bench.openings());
    }

    @Test
    public void aRefusalStillDoes() {
        bench.silence();
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(TvError.UNREACHABLE, bench.result());
        SystemClock.sleep(REST);
        bench.answers(FakeSamsungTv.Allow.REFUSE);
        assertEquals(TvError.NOT_PAIRED, bench.result());
        assertEquals(TvError.NOT_PAIRED, bench.result());
        assertEquals(3, bench.openings());
    }

    @Test
    public void anAcceptedOpeningStartsTheCountAgain() {
        for (int round = 0; round < 2; round++) {
            bench.silence();
            assertEquals(TvError.UNREACHABLE, bench.result());
            assertEquals(TvError.UNREACHABLE, bench.result());
            SystemClock.sleep(REST);
            bench.accepts();
            assertEquals("open", bench.result());
        }
    }

    @Test
    public void aNewPairingEndsTheRest() throws Exception {
        bench.silence();
        assertEquals(TvError.UNREACHABLE, bench.result());
        assertEquals(TvError.UNREACHABLE, bench.result());
        bench.accepts();
        bench.pair();
        assertEquals("open", bench.result());
    }

    @Test
    public void aTvThatCutsTheConnectionIsNotMarkedAtOnce() {
        bench.answers(FakeSamsungTv.Allow.CUT);
        assertEquals(TvError.UNREACHABLE, bench.result());
        bench.accepts();
        assertEquals("open", bench.result());
    }

    @Test
    public void anErrorOfTheTvIsNotARefusal() throws Exception {
        bench.answers(FakeSamsungTv.Allow.SILENCE);
        CompletableFuture<String> result = CompletableFuture.supplyAsync(bench::result);
        bench.opening();
        while (!result.isDone()) {
            try {
                bench.tv.say("{\"event\":\"ms.error\",\"data\":{\"message\":\"no\"}}");
            } catch (IOException e) {
                // The fake still has only the connection before this one, or the app closed this one.
            }
            Thread.sleep(10);
        }
        assertEquals(TvError.UNREACHABLE, result.get());
        bench.accepts();
        assertEquals("open", bench.result());
    }

    @Test
    public void withoutItsHttpSideASilentTvIsNeverMarked() {
        bench.silence();
        bench.tv.pages.remove(SamsungInfo.PATH);
        for (int i = 1; i <= 5; i++) {
            assertEquals(TvError.UNREACHABLE, bench.result());
            assertEquals(i, bench.openings());
            SystemClock.sleep(REST);
        }
        bench.accepts();
        assertEquals("open", bench.result());
    }

    @Test
    public void aConnectionThatWasNotTakenStartsNoRest() throws Exception {
        int port = bench.options.remotePort;
        try (ServerSocket gone = new ServerSocket(0, 1, SamsungBench.HERE)) {
            bench.options.remotePort = gone.getLocalPort();
        }
        for (int i = 0; i < 4; i++) {
            assertEquals(TvError.UNREACHABLE, bench.result());
        }
        bench.options.remotePort = port;
        assertEquals("open", bench.result());
    }
}
