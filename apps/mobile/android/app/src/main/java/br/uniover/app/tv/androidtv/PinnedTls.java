package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PinnedHandshake;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.IOException;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Locale;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLSocket;

/**
 * TLS with a TV, whose certificate is its own. While pairing, the code of the screen covers both certificates; after that
 * only the certificate proved there is accepted.
 */
final class PinnedTls {

    /** Inside this package only: the TV refused the certificate of this phone, which may be passing. */
    static final String CERTIFICATE_REFUSED = "certificate_refused";

    private PinnedTls() {}

    /** {@code pin}: the fingerprint this TV must show, or {@code null} while pairing, when the code proves it. */
    static SSLSocket over(Socket plain, TlsIdentity.Source identity, String pin, TvLimits limits) throws TvError {
        return over(plain, identity, pin, limits, TimeLeft.NO_LIMIT);
    }

    static SSLSocket over(Socket plain, TlsIdentity.Source identity, String pin, TvLimits limits, TimeLeft left)
        throws TvError {
        try {
            plain.setSoTimeout(limits.connectMs);
            KeyManager[] keys = { identity.get().keyManager() };
            return PinnedHandshake.over(plain, keys, pin, left.atMost(limits.exchangeMs)).socket();
        } catch (PinnedHandshake.OtherCertificate e) {
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.NOT_PAIRED);
        } catch (IOException e) {
            identity.reread();
            Dialer.closeQuietly(plain);
            throw new TvError(refusedByPeer(e) ? CERTIFICATE_REFUSED : TvError.UNREACHABLE);
        } catch (GeneralSecurityException | RuntimeException e) {
            identity.reread();
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.FAILED);
        }
    }

    /**
     * The TV sent a TLS alert, which is how it refuses a certificate it does not know. A connection that is only cut says
     * nothing about the pairing.
     */
    static boolean refusedByPeer(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            String message = cause.getMessage();
            if (message != null && message.toLowerCase(Locale.ROOT).contains("alert")) {
                return true;
            }
        }
        return false;
    }

    static X509Certificate peer(SSLSocket socket) throws TvError {
        try {
            return (X509Certificate) socket.getSession().getPeerCertificates()[0];
        } catch (IOException e) {
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    static String fingerprint(X509Certificate certificate) throws CertificateException {
        return PinnedHandshake.fingerprint(certificate);
    }
}
