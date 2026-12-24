package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;

import br.uniover.app.tv.androidtv.DeviceKeys;
import br.uniover.app.tv.core.DeviceNetwork;
import br.uniover.app.tv.core.IgnoredEvents;
import br.uniover.app.tv.core.KeystoreVault;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import java.io.File;
import java.net.InetAddress;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The whole path of a Samsung TV with the TLS of the device: "Allow", the token and a key. */
public class SamsungDeviceTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void pairsWithAllowAndPressesAKey() throws Exception {
        File keys = new File(folder.getRoot(), "keys");
        try (DeviceKeys store = new DeviceKeys(keys, "not-a-secret"); FakeSamsungTv tv = new FakeSamsungTv(keys)) {
            SamsungOptions options = new SamsungOptions();
            tv.ports(options);
            SamsungFamily family = new SamsungFamily(
                folder.getRoot(),
                new KeystoreVault(),
                DeviceNetwork.dialer(),
                new DeviceNetwork(),
                new TvLimits(),
                options
            );
            PairedTv accepted;
            try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
                assertEquals(TvPairing.Method.ALLOW, pairing.method());
                accepted = pairing.finish(null);
            }
            assertEquals("[TV] Test", accepted.name());
            assertEquals(FakeSamsungTv.TOKEN, accepted.data().get(SamsungFamily.TOKEN));
            PairedTv paired = new PairedTv(
                "tv", "samsung", accepted.name(), accepted.address(), accepted.mac(), accepted.data()
            );
            try (TvLink link = family.open(paired, new IgnoredEvents())) {
                link.key("OK", TvLink.Direction.SHORT);
                String message = tv.received.poll(5, TimeUnit.SECONDS);
                assertNotNull("no key arrived", message);
                assertEquals("KEY_ENTER", new JSONObject(message).getJSONObject("params").getString("DataOfCmd"));
            }
        }
    }
}
