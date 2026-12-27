package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvPairing;
import java.io.IOException;
import java.math.BigInteger;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.interfaces.RSAPublicKey;
import java.util.Arrays;
import java.util.Map;
import javax.net.ssl.SSLSocket;

/**
 * Pairing with the six characters the TV shows. The first two are a check of the others and of both certificates, so a
 * mistyped code is noticed here, before anything is sent. The certificate the code proved is the one every session of
 * this TV must show.
 */
final class CodePairing implements TvPairing {

    private final SSLSocket socket;
    /** The connection under {@link #socket}: closing it ends a read at once and writes nothing. */
    private final Socket plain;
    private final TvLimits limits;
    private final X509Certificate own;
    private final X509Certificate peer;
    private final String fingerprint;

    CodePairing(SSLSocket socket, Socket plain, X509Certificate own, TvLimits limits) throws TvError {
        this.socket = socket;
        this.plain = plain;
        this.limits = limits;
        this.own = own;
        try (Deadline whole = new Deadline(plain, limits.exchangeMs)) {
            peer = PinnedTls.peer(socket);
            fingerprint = PinnedTls.fingerprint(peer);
            exchange(PairingMessages.request(AndroidTvFamily.CLIENT_NAME), 11);
            exchange(PairingMessages.options(), 20);
            exchange(PairingMessages.configuration(), 31);
        } catch (IOException | CertificateException | TvError e) {
            close();
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    /** Sends one step and waits for the answer that has {@code field}. */
    private void exchange(Proto.Builder message, int field) throws IOException, TvError {
        socket.getOutputStream().write(message.framed());
        socket.getOutputStream().flush();
        Proto.Message answer = Proto.read(socket.getInputStream());
        int status = answer.number(2, PairingMessages.OK);
        if (status == PairingMessages.BAD_SECRET) {
            throw new TvError(TvError.WRONG_CODE);
        }
        if (status != PairingMessages.OK || answer.bytes(field) == null) {
            throw new TvError(TvError.PAIR_CLOSED);
        }
    }

    @Override
    public Method method() {
        return Method.CODE;
    }

    @Override
    public boolean matches(String code) throws TvError {
        return (secret(code)[0] & 0xff) == Integer.parseInt(code.substring(0, 2), 16);
    }

    @Override
    public PairedTv finish(String code) throws TvError {
        if (!matches(code)) {
            throw new TvError(TvError.WRONG_CODE);
        }
        byte[] secret = secret(code);
        try (Deadline whole = new Deadline(plain, limits.exchangeMs)) {
            exchange(PairingMessages.secret(secret), 41);
        } catch (IOException e) {
            throw new TvError(TvError.PAIR_CLOSED);
        }
        TvCertificate about = TvCertificate.of(peer);
        return new PairedTv(
            null,
            AndroidTvFamily.ID,
            about.name(),
            socket.getInetAddress().getHostAddress(),
            about.mac(),
            Map.of(PairedTv.CERTIFICATE, fingerprint)
        );
    }

    private byte[] secret(String code) throws TvError {
        byte[] nonce = { (byte) Integer.parseInt(code.substring(2, 4), 16), (byte) Integer.parseInt(code.substring(4), 16) };
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            for (X509Certificate certificate : new X509Certificate[] { own, peer }) {
                if (!(certificate.getPublicKey() instanceof RSAPublicKey key)) {
                    throw new TvError(TvError.FAILED);
                }
                digest.update(unsigned(key.getModulus()));
                digest.update(unsigned(key.getPublicExponent()));
            }
            return digest.digest(nonce);
        } catch (GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    private static byte[] unsigned(BigInteger number) {
        byte[] bytes = number.toByteArray();
        return bytes[0] == 0 ? Arrays.copyOfRange(bytes, 1, bytes.length) : bytes;
    }

    @Override
    public void close() {
        Dialer.closeQuietly(socket);
    }
}
