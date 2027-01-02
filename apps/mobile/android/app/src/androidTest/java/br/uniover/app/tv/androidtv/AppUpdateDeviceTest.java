package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.util.Base64;
import androidx.test.platform.app.InstrumentationRegistry;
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
import java.security.KeyFactory;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

/**
 * The two sides of an update of the app, each in its own process: run.sh runs the first, installs the app over itself and
 * runs the second. The list of TVs and the key of the phone are the ones of the app itself, in their real places.
 */
public class AppUpdateDeviceTest {

    private static final String ID = "updated-tv";

    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final TvLimits limits = new TvLimits();
    private final Dialer dialer = DeviceNetwork.dialer();
    private final PairedTvs tvs = new PairedTvs(new File(context.getNoBackupFilesDir(), "tvs"), new KeystoreVault());
    /** What the TV itself remembers. It is not replaced, but here it ends with the process. */
    private final SharedPreferences tvMemory = context.getSharedPreferences("fake-tv", Context.MODE_PRIVATE);

    @Test
    public void pairsTheTv() throws Exception {
        try (FakeAndroidTv tv = new FakeAndroidTv()) {
            PairedTv paired;
            try (TvPairing pairing = family(tv).pair(InetAddress.getLoopbackAddress())) {
                paired = pairing.finish(tv.codes.poll(5, TimeUnit.SECONDS));
            }
            tvs.put(new PairedTv(ID, "android", paired.name(), paired.address(), paired.mac(), paired.data()));
            boolean kept = tvMemory
                .edit()
                .putString("key", Base64.encodeToString(tv.identity.key().getEncoded(), Base64.NO_WRAP))
                .putString("certificate", Base64.encodeToString(tv.identity.certificate().getEncoded(), Base64.NO_WRAP))
                .putStringSet("phones", new HashSet<>(tv.paired))
                .commit();
            assertTrue(kept);
        }
    }

    @Test
    public void theTvTakesAKey() throws Exception {
        PairedTv paired = tvs.get(ID);
        assertNotNull("the update lost the TV", paired);
        TlsIdentity identity = new TlsIdentity(
            KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(remembered("key"))),
            SelfSigned.parse(remembered("certificate"))
        );
        try (FakeAndroidTv tv = new FakeAndroidTv(identity)) {
            tv.paired.addAll(tvMemory.getStringSet("phones", Set.of()));
            try (TvLink link = family(tv).open(paired, new IgnoredEvents())) {
                link.key("OK", TvLink.Direction.SHORT);
                assertEquals("configure:615", received(tv));
                assertEquals("active:615", received(tv));
                assertEquals("520408171003", received(tv));
            }
        }
    }

    private AndroidTvFamily family(FakeAndroidTv tv) {
        return new AndroidTvFamily(
            dialer,
            new KeystoreIdentity(),
            (type, search) -> {},
            limits,
            tv.ports(),
            AdbTvs.create(dialer, tvs, limits, SystemClock::elapsedRealtime),
            SystemClock::elapsedRealtime
        );
    }

    private byte[] remembered(String name) {
        return Base64.decode(tvMemory.getString(name, ""), Base64.NO_WRAP);
    }

    private static String received(FakeAndroidTv tv) throws InterruptedException {
        return tv.received.poll(5, TimeUnit.SECONDS);
    }
}
