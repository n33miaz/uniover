package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;

import br.uniover.app.tv.core.DeviceNetwork;
import br.uniover.app.tv.core.IgnoredEvents;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import java.net.InetAddress;
import java.util.List;
import org.junit.Test;

/** A Roku, which has nothing to accept, with the sockets and the XML reader of the device. */
public class RokuDeviceTest {

    @Test
    public void addsTheRokuAndPressesAKey() throws Exception {
        try (FakeRoku roku = new FakeRoku()) {
            RokuFamily family = new RokuFamily(
                DeviceNetwork.dialer(),
                new TvLimits(),
                new RokuOptions(roku.port(), 2_000, 5_000, 16 * 1024),
                () -> {}
            );
            PairedTv accepted;
            try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
                assertEquals(TvPairing.Method.NONE, pairing.method());
                accepted = pairing.finish(null);
            }
            assertEquals("Sala de Teste", accepted.name());
            PairedTv paired = new PairedTv("tv", "roku", accepted.name(), accepted.address(), null, accepted.data());
            try (TvLink link = family.open(paired, new IgnoredEvents())) {
                link.key("HOME", TvLink.Direction.SHORT);
            }
            assertEquals(List.of("/keypress/Home"), roku.posts);
        }
    }
}
