package br.uniover.app.schedule;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.FakeFamily;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedPower;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamilies;
import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The turning off without the page, with a family that has no network. */
public class PairedPowerTest {

    private static final String SALA = "tv-sala";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private Set<Feature> features = Set.of(Feature.KEY, Feature.POWER_OFF);
    private final FakeFamily family = new FakeFamily() {
        @Override
        public Set<Feature> features() {
            return features;
        }
    };
    private LocalNetwork network = new LocalNetwork(InetAddress.getLoopbackAddress(), 8, List.of());
    private PairedTvs tvs;
    private PairedPower power;

    @Before
    public void setUp() throws Exception {
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        tvs.put(new PairedTv(SALA, "android", "Sala", "192.168.40.50", null, Map.of()));
        power = new PairedPower(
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
            }
        );
    }

    private static String code(org.junit.function.ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    @Test
    public void opensTheTvAsksAndPressesTheButtonOnce() throws Exception {
        assertEquals("off", power.off(SALA, () -> assertTrue(family.sent.isEmpty() && family.links.size() == 1)));
        assertEquals(List.of("POWER"), family.sent);
        assertFalse(family.links.get(0).isOpen());
        // What the session taught about the TV is kept, as when the page opens it.
        assertEquals("c1", tvs.get(SALA).data().get(PairedTv.CERTIFICATE));
    }

    @Test
    public void sendsNothingWhenTheLastStepRefuses() {
        assertEquals(TvError.CANCELLED, code(() -> power.off(SALA, () -> {
            throw new TvError(TvError.CANCELLED);
        })));
        assertTrue(family.sent.isEmpty());
        assertFalse(family.links.get(0).isOpen());
    }

    @Test
    public void saysWhyNothingWasSent() {
        family.openError = new TvError(TvError.UNREACHABLE);
        assertEquals(TvError.UNREACHABLE, code(() -> power.off(SALA, () -> {})));
        network = null;
        assertEquals(TvError.NO_NETWORK, code(() -> power.off(SALA, () -> {})));
        assertEquals(TvError.UNKNOWN_TV, code(() -> power.off("another", () -> {})));
    }

    @Test
    public void onlyATvTheAppCanTurnOffPassesTheCheck() throws Exception {
        power.check(SALA);
        assertEquals(TvError.UNKNOWN_TV, code(() -> power.check("another")));
        assertEquals(TvError.UNKNOWN_TV, code(() -> power.check(null)));
        features = Set.of(Feature.KEY);
        assertEquals(TvError.UNSUPPORTED, code(() -> power.check(SALA)));
    }

    @Test
    public void namesTheTvForTheNotification() {
        assertEquals("Sala", power.name(SALA));
        assertNull(power.name("another"));
    }
}
