package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.net.InetAddress;
import java.net.Socket;
import java.util.Set;
import javax.net.ssl.SSLSocket;
import org.junit.Test;

public class PinnedTlsTest {

    private static SSLSocket connect(FakeAndroidTv tv, TlsIdentity phone, String pin) throws Exception {
        Socket plain = new Socket(InetAddress.getLoopbackAddress(), tv.ports().pairing());
        return PinnedTls.over(plain, () -> phone, pin, new TvLimits());
    }

    @Test
    public void thePinnedCertificateOpensARestrictedSession() throws Exception {
        TlsIdentity phone = FakeAndroidTv.newIdentity("phone");
        try (FakeAndroidTv tv = new FakeAndroidTv();
            SSLSocket socket = connect(tv, phone, PinnedTls.fingerprint(tv.identity.certificate()))) {
            assertEquals(Set.of("TLSv1.2", "TLSv1.3"), Set.of(socket.getEnabledProtocols()));
            assertEquals(tv.identity.certificate(), PinnedTls.peer(socket));
        }
    }

    @Test
    public void anotherCertificateIsNotThePairedTv() throws Exception {
        TlsIdentity phone = FakeAndroidTv.newIdentity("phone");
        String other = PinnedTls.fingerprint(FakeAndroidTv.newIdentity("another").certificate());
        try (FakeAndroidTv tv = new FakeAndroidTv()) {
            TvError error = assertThrows(TvError.class, () -> connect(tv, phone, other));

            assertEquals(TvError.NOT_PAIRED, error.code);
        }
    }
}
