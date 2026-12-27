package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvLook;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** What a Samsung TV tells of its power over plain HTTP, without opening the remote. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungLookTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private SamsungBench bench;
    private PairedTv paired;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
        paired = bench.tvs.get(SamsungBench.ID);
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    @Test
    public void readsThePowerAndOpensNothingOnTheTv() {
        int openings = bench.openings();
        assertTrue(bench.family.asksPower());
        assertEquals(TvLook.ON, bench.family.look(paired));
        bench.tv.power = "standby";
        assertEquals(TvLook.STANDBY, bench.family.look(paired));
        bench.tv.power = "off";
        assertEquals("a TV that answers is not without power", TvLook.STANDBY, bench.family.look(paired));
        assertEquals(openings, bench.openings());
    }

    @Test
    public void aTvThatDoesNotTellThePowerOnlyAnswers() {
        bench.tv.power = "";
        assertEquals(TvLook.ANSWERS, bench.family.look(paired));
    }

    @Test
    public void anAnswerThatFailsIsNotSilence() {
        bench.drops.set(1);
        assertEquals(TvLook.ANSWERS, bench.family.look(paired));
    }

    @Test
    public void anotherTvAtTheAddressSaysNothingOfThisOne() {
        assertEquals(TvLook.NOTHING, bench.family.look(paired.with(SamsungFamily.DEVICE, "another-device-id")));
    }

    @Test
    public void nobodyAtTheAddressIsSilence() {
        // The rule of the bench refuses it, so a connection to it ends as one that nobody answered.
        assertEquals(TvLook.SILENT, bench.family.look(paired.withAddress("192.0.2.9")));
    }
}
