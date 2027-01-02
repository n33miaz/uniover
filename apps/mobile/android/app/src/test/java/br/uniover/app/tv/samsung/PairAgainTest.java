package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.SealedFile;
import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.TimeUnit;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PairAgainTest {

    private static final String TV = "aa11";
    private static final String OTHER = "bb22";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final MemoryVault vault = new MemoryVault();
    private final SamsungOptions options = new SamsungOptions();
    private long now = 1_000;
    private File file;

    @Before
    public void setUp() {
        file = new File(folder.getRoot(), "pair-again");
        options.silentRestMs = new long[] { 10, 100 };
        options.silentOpenings = 3;
    }

    private PairAgain open() {
        return new PairAgain(file, vault, options, () -> now);
    }

    /** Lists {@link #TV} after silences, without a refusal. */
    private void listUnanswered(PairAgain pairAgain) throws Exception {
        for (int i = 0; i < options.silentOpenings; i++) {
            pairAgain.silent(TV, true);
        }
    }

    /** The rest that starts now ends exactly after {@code millis}. */
    private void assertRests(PairAgain pairAgain, long millis) {
        long start = now;
        now = start + millis - 1;
        assertTrue(pairAgain.rests(TV));
        now = start + millis;
        assertFalse(pairAgain.rests(TV));
    }

    @Test
    public void nothingIsListedOrRestingAtFirst() throws Exception {
        PairAgain pairAgain = open();
        assertFalse(pairAgain.has(TV));
        assertFalse(pairAgain.rests(TV));
        assertFalse(file.exists());
    }

    @Test
    public void addedCertificatesSurviveARestart() throws Exception {
        PairAgain pairAgain = open();
        pairAgain.add(TV);
        pairAgain.add(OTHER);
        PairAgain restarted = open();
        assertTrue(restarted.has(TV));
        assertTrue(restarted.has(OTHER));
    }

    @Test
    public void removingForgetsOnlyThatCertificateAndItsRest() throws Exception {
        PairAgain pairAgain = open();
        pairAgain.add(TV);
        pairAgain.add(OTHER);
        pairAgain.silent(TV, false);
        pairAgain.silent(TV, false);
        pairAgain.remove(TV);
        assertFalse(pairAgain.has(TV));
        assertFalse(pairAgain.rests(TV));
        PairAgain restarted = open();
        assertFalse(restarted.has(TV));
        assertTrue(restarted.has(OTHER));
    }

    @Test
    public void addingAKnownOrRemovingAnUnknownCertificateWritesNothing() throws Exception {
        PairAgain pairAgain = open();
        pairAgain.remove(TV);
        assertFalse(file.exists());
        pairAgain.add(TV);
        byte[] saved = Files.readAllBytes(file.toPath());
        pairAgain.add(TV);
        pairAgain.remove(OTHER);
        // Every write is sealed with a new IV, so the same bytes mean that there was none.
        assertArrayEquals(saved, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void theRestGrowsAndTheLastOneRepeats() throws Exception {
        PairAgain pairAgain = open();
        for (long rest : new long[] { 10, 100, 100, 100 }) {
            assertFalse(pairAgain.silent(TV, false));
            assertRests(pairAgain, rest);
        }
        assertFalse(pairAgain.rests(OTHER));
        assertFalse("a TV that is off is never given up", pairAgain.has(TV));
    }

    @Test
    public void theLastSilentOpeningOfATvThatIsOnListsIt() throws Exception {
        PairAgain pairAgain = open();
        assertFalse(pairAgain.silent(TV, true));
        assertFalse(pairAgain.silent(TV, false));
        assertFalse(pairAgain.silent(TV, true));
        assertFalse(pairAgain.silent(OTHER, true));
        assertFalse(pairAgain.has(TV));
        assertTrue(pairAgain.silent(TV, true));
        assertFalse(pairAgain.rests(TV));
        assertFalse(pairAgain.has(OTHER));
        assertTrue(open().has(TV));
    }

    @Test
    public void anAcceptedOpeningStartsTheCountAgain() throws Exception {
        PairAgain pairAgain = open();
        pairAgain.silent(TV, true);
        pairAgain.silent(TV, true);
        pairAgain.accepted(TV);
        assertFalse(pairAgain.rests(TV));
        assertFalse(pairAgain.silent(TV, true));
        assertRests(pairAgain, 10);
        assertFalse(pairAgain.silent(TV, true));
        assertTrue(pairAgain.silent(TV, true));
    }

    @Test
    public void anAcceptedOpeningDoesNotUnlistACertificate() throws Exception {
        PairAgain pairAgain = open();
        pairAgain.add(TV);
        pairAgain.accepted(TV);
        assertTrue(pairAgain.has(TV));
    }

    @Test
    public void anEntryEndsWithItsRest() throws Exception {
        now = 5_000;
        listUnanswered(open());
        now += options.unansweredRestMs - 1;
        assertTrue(open().has(TV));
        now++;
        assertFalse(open().has(TV));
    }

    @Test
    public void aDateSetBackStartsTheRestOver() throws Exception {
        now = TimeUnit.DAYS.toMillis(365);
        listUnanswered(open());
        now = 5_000;
        assertTrue(open().has(TV));
        // Not until the old date comes again: one whole rest, also when the app restarts.
        now += options.unansweredRestMs - 1;
        assertTrue(open().has(TV));
        now++;
        assertFalse(open().has(TV));
    }

    @Test
    public void anAcceptedOpeningEndsTheRestAlsoWhenTheDateWasSetBack() throws Exception {
        now = 5_000;
        PairAgain pairAgain = open();
        listUnanswered(pairAgain);
        now = 100;
        pairAgain.accepted(TV);
        assertFalse(pairAgain.has(TV));
        assertFalse(open().has(TV));
    }

    @Test
    public void restartingThePhoneDoesNotHoldASilentTvForEver() throws Exception {
        long[] date = { 1_000_000_000_000L };
        now = 5_000;
        new PairAgain(file, vault, options, () -> now, () -> date[0]).silent(TV, true);
        options.silentOpenings = 1;
        new PairAgain(file, vault, options, () -> now, () -> date[0]).silent(TV, true);
        // Later the phone, restarted meanwhile, has been on as long as when the TV was listed, and a bit more.
        date[0] += options.unansweredRestMs;
        now = 6_000;
        assertFalse(new PairAgain(file, vault, options, () -> now, () -> date[0]).has(TV));
    }

    @Test
    public void oneRefusalEndsWithItsRestAndAnAcceptForgetsIt() throws Exception {
        now = 5_000;
        open().add(TV);
        now += options.unansweredRestMs - 1;
        assertTrue(open().refused(TV));
        now++;
        PairAgain rested = open();
        assertFalse(rested.refused(TV));
        assertFalse(rested.has(TV));
        rested.accepted(TV);
        rested.add(TV);
        now += options.unansweredRestMs;
        assertFalse("counted from the start", open().refused(TV));
    }

    @Test
    public void silenceAfterARefusalIsNotAnotherRefusal() throws Exception {
        now = 5_000;
        open().add(TV);
        now += options.unansweredRestMs;
        assertTrue(open().silent(TV, true));
        now += options.unansweredRestMs;
        assertFalse(open().refused(TV));
    }

    @Test
    public void aSecondRefusalStaysAlsoAfterALongTimeAndARestart() throws Exception {
        now = 5_000;
        open().add(TV);
        now += options.unansweredRestMs;
        open().add(TV);
        now += TimeUnit.DAYS.toMillis(365);
        assertTrue(open().has(TV));
        // The date was set back to before the refusal.
        now = 100;
        PairAgain restarted = open();
        assertTrue(restarted.has(TV));
        restarted.accepted(TV);
        assertTrue(restarted.has(TV));
    }

    @Test
    public void aRefusalDuringTheRestOfASilentTvCounts() throws Exception {
        PairAgain pairAgain = open();
        listUnanswered(pairAgain);
        pairAgain.add(TV);
        assertTrue(open().refused(TV));
    }

    @Test
    public void aReadThatFailsIsReportedAndTriedAgain() throws Exception {
        open().add(TV);
        PairAgain pairAgain = open();
        vault.failNext(1);
        assertEquals(TvError.FAILED, assertThrows(TvError.class, () -> pairAgain.has(TV)).code);
        assertTrue(pairAgain.has(TV));
    }

    @Test
    public void aWriteThatFailsStillCountsUntilTheAppRestarts() throws Exception {
        PairAgain pairAgain = open();
        assertFalse(pairAgain.has(TV));
        vault.failNext(1);
        pairAgain.add(TV);
        assertTrue(pairAgain.has(TV));
        assertFalse(open().has(TV));
    }

    @Test
    public void aMalformedLineIsIgnoredAndTheOthersLoad() throws Exception {
        String lines = OTHER + " 1000 1\n" + TV + " soon 1\ncc33 99999999999999999999 0\ndd44 1000 0\n";
        new SealedFile(file, vault).write(lines.getBytes(StandardCharsets.US_ASCII));
        PairAgain pairAgain = open();
        assertFalse(pairAgain.has(TV));
        assertFalse(pairAgain.has("cc33"));
        assertTrue(pairAgain.has(OTHER));
        assertTrue(pairAgain.has("dd44"));
    }

    @Test
    public void aDamagedFileCountsAsEmpty() throws Exception {
        Files.write(file.toPath(), new byte[] { 1, 2, 3 });
        PairAgain pairAgain = open();
        assertFalse(pairAgain.has(TV));
        pairAgain.add(TV);
        assertTrue(open().has(TV));
    }
}
