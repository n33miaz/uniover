package br.uniover.app.tv.core;

import java.io.IOException;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * TLS with a TV, whose certificate is its own: the same versions and the same pin rule for every family. The pin is
 * decided inside the handshake, before anything of the phone is sent.
 */
public record PinnedHandshake(SSLSocket socket, String certificate) {
    private static final Set<String> VERSIONS = Set.of("TLSv1.2", "TLSv1.3");

    /** The TV showed a certificate other than the pinned one. */
    public static final class OtherCertificate extends IOException {

        private OtherCertificate(IOException cause) {
            super("not the paired TV", cause);
        }
    }

    /**
     * {@code keys}: what the phone presents, or {@code null} for nothing. {@code pin}: the fingerprint this TV must show,
     * or {@code null} while pairing. On failure the caller closes {@code plain}.
     */
    public static PinnedHandshake over(Socket plain, KeyManager[] keys, String pin, long handshakeMs)
        throws IOException, GeneralSecurityException {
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
        // A context of its own keeps no session to resume, so every connection shows the certificate.
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(keys, new TrustManager[] { trust }, null);
        SSLSocket socket = (SSLSocket) context
            .getSocketFactory()
            .createSocket(plain, plain.getInetAddress().getHostAddress(), plain.getPort(), true);
        socket.setEnabledProtocols(versions(socket.getSupportedProtocols()));
        try (Deadline whole = new Deadline(plain, handshakeMs)) {
            socket.startHandshake();
        } catch (IOException e) {
            throw refused[0] ? new OtherCertificate(e) : e;
        }
        if (seen[0] == null) {
            throw new IOException("no certificate");
        }
        return new PinnedHandshake(socket, seen[0]);
    }

    /** The versions of {@code supported} that a session with a TV may use. */
    static String[] versions(String[] supported) {
        return Arrays.stream(supported).filter(VERSIONS::contains).toArray(String[]::new);
    }

    /** SHA-256 of the certificate, in hexadecimal: what is kept as the pin. */
    public static String fingerprint(X509Certificate certificate) throws CertificateException {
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
