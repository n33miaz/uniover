package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;

import android.os.SystemClock;
import br.uniover.app.tv.adb.AdbTvs;
import br.uniover.app.tv.core.DeviceNetwork;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.IgnoredEvents;
import br.uniover.app.tv.core.KeystoreVault;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import java.io.File;
import java.net.InetAddress;
import java.util.concurrent.TimeUnit;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The whole path of an Android TV with the identity of the Android Keystore: the code, the session and a key. */
public class AndroidTvDeviceTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void pairsWithTheCodeAndPressesAKey() throws Exception {
        try (FakeAndroidTv tv = new FakeAndroidTv()) {
            TvLimits limits = new TvLimits();
            Dialer dialer = DeviceNetwork.dialer();
            PairedTvs tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new KeystoreVault());
            AndroidTvFamily family = new AndroidTvFamily(
                dialer,
                new KeystoreIdentity(),
                (type, search) -> {},
                limits,
                tv.ports(),
                AdbTvs.create(dialer, tvs, limits, SystemClock::elapsedRealtime),
                SystemClock::elapsedRealtime
            );
            PairedTv paired;
            try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
                assertEquals(TvPairing.Method.CODE, pairing.method());
                paired = pairing.finish(tv.codes.poll(5, TimeUnit.SECONDS));
            }
            assertEquals("TV de Teste", paired.name());
            tvs.put(new PairedTv("tv", "android", paired.name(), paired.address(), paired.mac(), paired.data()));
            try (TvLink link = family.open(tvs.get("tv"), new IgnoredEvents())) {
                link.key("OK", TvLink.Direction.SHORT);
                assertEquals("pair:UniOver Phone", received(tv));
                assertEquals("configure:615", received(tv));
                assertEquals("active:615", received(tv));
                assertEquals("520408171003", received(tv));
            }
        }
    }

    private static String received(FakeAndroidTv tv) throws InterruptedException {
        return tv.received.poll(5, TimeUnit.SECONDS);
    }
}
