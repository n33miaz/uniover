package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PinnedHandshake;
import br.uniover.app.tv.core.TvError;
import java.io.IOException;
import java.net.Socket;
import java.security.GeneralSecurityException;
import javax.net.ssl.SSLSocket;

/** The session of a Samsung TV: the certificate shown when somebody chose "Allow" is the one every session must show. */
record PinnedConnection(SSLSocket socket, String certificate) {

    /** {@code pin}: the fingerprint this TV must show, or {@code null} while pairing, when no token is sent. */
    static PinnedConnection over(Socket plain, String pin, long handshakeMs) throws TvError {
        try {
            PinnedHandshake secure = PinnedHandshake.over(plain, null, pin, handshakeMs);
            return new PinnedConnection(secure.socket(), secure.certificate());
        } catch (PinnedHandshake.OtherCertificate e) {
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.NOT_PAIRED);
        } catch (IOException e) {
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.UNREACHABLE);
        } catch (GeneralSecurityException | RuntimeException e) {
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.FAILED);
        }
    }
}
