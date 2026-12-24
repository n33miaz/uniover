package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TvError;
import java.io.IOException;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * TLS with a TV, whose certificate is its own. The one shown when somebody chose "Allow" is the one every session must
 * show, and that is decided inside the handshake: before anything of the phone is sent.
 */
record PinnedConnection(SSLSocket socket, String certificate) {
    private static final Set<String> VERSIONS = Set.of("TLSv1.2", "TLSv1.3");

    /** {@code pin}: the fingerprint this TV must show, or {@code null} while pairing, when no token is sent. */
    static PinnedConnection over(Socket plain, String pin, long handshakeMs) throws TvError {
        String[] seen = new String[1];
        boolean[] refused = new boolean[1];
        X509TrustManager trust = new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                throw new CertificateException("not a server");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                seen[0] = fingerprint(chain[0]);
                if (pin != null && !pin.equals(seen[0])) {
                    refused[0] = true;
                    throw new CertificateException("not the paired TV");
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
        try (Deadline whole = new Deadline(plain, handshakeMs)) {
            // A context of its own keeps no session to resume, so every connection shows the certificate.
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[] { trust }, null);
            SSLSocket socket = (SSLSocket) context
                .getSocketFactory()
                .createSocket(plain, plain.getInetAddress().getHostAddress(), plain.getPort(), true);
            socket.setEnabledProtocols(
                Arrays.stream(socket.getSupportedProtocols()).filter(VERSIONS::contains).toArray(String[]::new)
            );
            socket.startHandshake();
            if (seen[0] == null) {
                throw new IOException("no certificate");
            }
            return new PinnedConnection(socket, seen[0]);
        } catch (IOException e) {
            Dialer.closeQuietly(plain);
            throw new TvError(refused[0] ? TvError.NOT_PAIRED : TvError.UNREACHABLE);
        } catch (GeneralSecurityException | RuntimeException e) {
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.FAILED);
        }
    }

    private static String fingerprint(X509Certificate certificate) throws CertificateException {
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
