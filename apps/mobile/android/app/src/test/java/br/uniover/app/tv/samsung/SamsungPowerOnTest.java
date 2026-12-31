package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvLink;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** The button that turns on a TV in standby. It is a toggle: one press too many turns the TV off again. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungPowerOnTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private SamsungBench bench;
    private TvLink link;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
        bench.tv.power = "standby";
        link = bench.open();
    }

    @After
    public void tearDown() throws Exception {
        link.close();
        bench.close();
    }

    private static void until(BooleanSupplier done) throws Exception {
        for (int i = 0; i < 500 && !done.getAsBoolean(); i++) {
            Thread.sleep(10);
        }
        assertTrue(done.getAsBoolean());
    }

    private long presses() {
        return bench.tv.received.stream().filter(text -> text.contains("KEY_POWER")).count();
    }

    @Test
    public void aTvInStandbyGetsTheButtonOnce() throws Exception {
        link.powerOn();
        until(() -> "on".equals(bench.tv.power));
        link.powerOn();
        assertEquals(1, presses());
    }

    /** It may still say standby while it starts. */
    @Test
    public void aTvThatStillSaysStandbyIsNotPressedAgain() throws Exception {
        bench.tv.powerKeyWorks = false;
        link.powerOn();
        until(() -> presses() == 1);
        link.powerOn();
        // A press would arrive before this text.
        link.key("OK", TvLink.Direction.SHORT);
        until(() -> bench.tv.received.stream().anyMatch(text -> text.contains("KEY_ENTER")));
        assertEquals(1, presses());
    }

    @Test
    public void aTvThatDoesNotTellItsPowerIsNotPressed() throws Exception {
        bench.tv.power = "";
        link.powerOn();
        link.key("OK", TvLink.Direction.SHORT);
        until(() -> !bench.tv.received.isEmpty());
        assertEquals(0, presses());
    }

    @Test
    public void aTvPairedWithoutItsHardwareAddressLearnsItWhenItOpens() throws Exception {
        PairedTv known = bench.tvs.get(SamsungBench.ID);
        String mac = known.mac();
        bench.tvs.put(known.withMac(null));
        try (TvLink again = bench.open()) {
            again.kept();
            until(() -> {
                try {
                    return mac.equals(bench.tvs.get(SamsungBench.ID).mac());
                } catch (Exception e) {
                    return false;
                }
            });
        }
    }
}
