package br.uniover.app.tv.adb;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import android.content.pm.PackageInfo;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import java.util.Set;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.shadow.api.Shadow;

@RunWith(RobolectricTestRunner.class)
public class AndroidFilesTest {

    private static final Signature OURS = new Signature(new byte[] { 1, 2, 3 });
    private static final Signature OTHER = new Signature(new byte[] { 4, 5, 6 });

    private static String hash(Signature signature) {
        return ReleaseApk.sha256(signature.toByteArray());
    }

    private static PackageInfo info() {
        PackageInfo info = new PackageInfo();
        info.packageName = "br.uniover.launcher";
        info.setLongVersionCode(8_001);
        return info;
    }

    @Test
    public void theSignersAreTheOnesOfTheContent() {
        PackageInfo info = info();
        info.signatures = new Signature[] { OTHER };
        info.signingInfo = Shadow.newInstanceOf(SigningInfo.class);
        Shadows.shadowOf(info.signingInfo).setSignatures(new Signature[] { OURS });
        assertEquals(new ReleaseApk.Details("br.uniover.launcher", 8_001, Set.of(hash(OURS))), AndroidFiles.details(info));
    }

    @Test
    public void withoutThemTheOlderFieldTellsAndNothingIsAssumed() {
        PackageInfo info = info();
        assertEquals(Set.of(), AndroidFiles.details(info).signers());
        info.signatures = new Signature[] { OURS, OTHER };
        assertEquals(Set.of(hash(OURS), hash(OTHER)), AndroidFiles.details(info).signers());
        assertNull(AndroidFiles.details(null));
    }

    @Test
    public void whatIsNotAnApkIsNotRead() {
        assertNull(AndroidFiles.readApk(RuntimeEnvironment.getApplication(), new byte[] { 'P', 'K', 3, 4 }));
    }
}
