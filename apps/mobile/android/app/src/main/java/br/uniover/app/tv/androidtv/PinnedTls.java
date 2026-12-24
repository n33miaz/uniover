package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.IOException;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Locale;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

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
        boolean[] refused = new boolean[1];
        try {
            plain.setSoTimeout(limits.connectMs);
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(
                new KeyManager[] { identity.get().keyManager() },
                new TrustManager[] {
                    new X509TrustManager() {
                        @Override
                        public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                            throw new CertificateException("not a server");
                        }

                        @Override
                        public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                            if (pin != null && !pin.equals(fingerprint(chain[0]))) {
                                refused[0] = true;
                                throw new CertificateException("not the paired TV");
                            }
                        }

                        @Override
                        public X509Certificate[] getAcceptedIssuers() {
                            return new X509Certificate[0];
                        }
                    },
                },
                null
            );
            SSLSocket socket = (SSLSocket) context
                .getSocketFactory()
                .createSocket(plain, plain.getInetAddress().getHostAddress(), plain.getPort(), true);
            try (Deadline whole = new Deadline(plain, limits.exchangeMs)) {
                socket.startHandshake();
            }
            return socket;
        } catch (IOException e) {
            Dialer.closeQuietly(plain);
            if (refused[0]) {
                throw new TvError(TvError.NOT_PAIRED);
            }
            throw new TvError(refusedByPeer(e) ? CERTIFICATE_REFUSED : TvError.UNREACHABLE);
        } catch (GeneralSecurityException | RuntimeException e) {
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
        try {
            StringBuilder text = new StringBuilder();
            for (byte part : MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded())) {
                text.append(String.format(Locale.ROOT, "%02x", part));
            }
            return text.toString();
        } catch (GeneralSecurityException e) {
            throw new CertificateException(e);
        }
    }
}
