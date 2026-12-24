package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.DeviceNetwork;
import br.uniover.app.tv.core.KeystoreVault;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.File;
import java.io.IOException;
import java.net.InetAddress;
import java.security.KeyStore;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLSocket;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The two identities of the phone in a TLS handshake of the device, with a TV that asks for a certificate. */
public class IdentityDeviceTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final TvLimits limits = new TvLimits();
    private FakeAndroidTv tv;

    @Before
    public void setUp() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        store.deleteEntry("uniover.tv.android");
        tv = new FakeAndroidTv();
    }

    @After
    public void tearDown() throws Exception {
        tv.close();
    }

    private TlsIdentity.Source wrapped() {
        return new WrappedIdentity(new File(folder.getRoot(), "identity"), new KeystoreVault());
    }

    private SSLSocket connect(TlsIdentity.Source identity, String pin) throws TvError {
        InetAddress here = InetAddress.getLoopbackAddress();
        return PinnedTls.over(
            DeviceNetwork.dialer().open(here, tv.ports().remote(), limits.connectMs),
            identity,
            pin,
            limits
        );
    }

    private String pin() throws Exception {
        return PinnedTls.fingerprint(tv.identity.certificate());
    }

    /** The TV speaks only after it accepted the certificate, so its first message is the proof. */
    private void isAccepted(TlsIdentity.Source identity) throws Exception {
        try (SSLSocket socket = connect(identity, pin())) {
            assertEquals(tv.identity.certificate(), PinnedTls.peer(socket));
            assertEquals("TV Test", Proto.read(socket.getInputStream()).message(1).message(2).text(1));
        }
    }

    /** The handshake or, with TLS 1.3, the first reading tells that the TV refused the certificate. */
    private void isRefusedUntilPaired(TlsIdentity.Source identity) throws Exception {
        Exception refusal = assertThrows(Exception.class, () -> {
            try (SSLSocket socket = connect(identity, pin())) {
                Proto.read(socket.getInputStream());
            }
        });
        assertTrue(
            String.valueOf(refusal),
            refusal instanceof TvError error
                ? PinnedTls.CERTIFICATE_REFUSED.equals(error.code)
                : refusal instanceof IOException && PinnedTls.refusedByPeer(refusal)
        );
        tv.paired.add(PinnedTls.fingerprint(identity.get().certificate()));
        isAccepted(identity);
    }

    private void refusesAnotherTv(TlsIdentity.Source identity) throws Exception {
        String other = PinnedTls.fingerprint(FakeAndroidTv.newIdentity("another").certificate());
        tv.paired.add(PinnedTls.fingerprint(identity.get().certificate()));
        TvError error = assertThrows(TvError.class, () -> connect(identity, other));
        assertEquals(TvError.NOT_PAIRED, error.code);
        assertNull(tv.received.poll(300, TimeUnit.MILLISECONDS));
    }

    @Test
    public void theKeystoreCertificateIsPresentedAndAccepted() throws Exception {
        isRefusedUntilPaired(new KeystoreIdentity());
    }

    @Test
    public void theWrappedCertificateIsPresentedAndAccepted() throws Exception {
        isRefusedUntilPaired(wrapped());
    }

    @Test
    public void theKeystoreIdentityRefusesAnotherTv() throws Exception {
        refusesAnotherTv(new KeystoreIdentity());
    }

    @Test
    public void theWrappedIdentityRefusesAnotherTv() throws Exception {
        refusesAnotherTv(wrapped());
    }

    @Test
    public void bothIdentitiesSurviveANewInstance() throws Exception {
        TlsIdentity keystore = new KeystoreIdentity().get();
        assertNull("the private key can be read", keystore.key().getEncoded());
        TlsIdentity software = wrapped().get();
        assertNotEquals(keystore.certificate(), software.certificate());
        tv.paired.add(PinnedTls.fingerprint(keystore.certificate()));
        tv.paired.add(PinnedTls.fingerprint(software.certificate()));
        isAccepted(new KeystoreIdentity());
        isAccepted(wrapped());
    }
}
