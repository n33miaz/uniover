package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.junit.BeforeClass;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;

/** The phone's side of the pairing with a code, against a TV on loopback that answers only what each test tells it. */
public class CodePairingTest {

    private static final String REQUEST_ACCEPTED = "07080210c8015a00";
    private static final String OPTIONS_ACCEPTED = "08080210c801a20100";
    private static final String CONFIGURATION_ACCEPTED = "08080210c801fa0100";
    private static final String SECRET_ACCEPTED = "0b080210c801ca02030a0101";
    private static final String SECRET_REFUSED = "050802109203";
    private static final byte[] NONCE = { 0x0A, (byte) 0xF3 };

    private static TlsIdentity phone;
    private static TlsIdentity television;
    private static TlsIdentity stranger;

    @BeforeClass
    public static void identities() throws Exception {
        phone = FakeAndroidTv.newIdentity("phone");
        television = FakeAndroidTv.newIdentity("atvremote/test/test/TV de Teste/02:00:5E:10:20:30");
        stranger = FakeAndroidTv.newIdentity("stranger");
    }

    /** Sends one answer for each message it reads, then reads one more and closes the connection. */
    private static final class ScriptedTv implements AutoCloseable {

        final BlockingQueue<byte[]> secrets = new LinkedBlockingQueue<>();
        private final SSLServerSocket server;

        ScriptedTv(String... answers) throws Exception {
            SSLContext context = SSLContext.getInstance("TLS");
            TrustManager anyPhone = new X509TrustManager() {
                @Override
                public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {}

                @Override
                public void checkServerTrusted(X509Certificate[] chain, String type) {}

                @Override
                public X509Certificate[] getAcceptedIssuers() {
                    return new X509Certificate[0];
                }
            };
            context.init(new KeyManager[] { television.keyManager() }, new TrustManager[] { anyPhone }, null);
            server = (SSLServerSocket) context.getServerSocketFactory().createServerSocket(0, 1, InetAddress.getLoopbackAddress());
            server.setNeedClientAuth(true);
            Thread thread = new Thread(() -> serve(answers));
            thread.setDaemon(true);
            thread.start();
        }

        private void serve(String[] answers) {
            try (SSLSocket socket = (SSLSocket) server.accept()) {
                for (String answer : answers) {
                    keep(Proto.read(socket.getInputStream()));
                    socket.getOutputStream().write(ProtoTest.bytes(answer));
                }
                keep(Proto.read(socket.getInputStream()));
            } catch (IOException e) {
                // The phone left or the test ended.
            }
        }

        private void keep(Proto.Message message) throws IOException {
            if (message.message(40) != null) {
                secrets.add(message.message(40).bytes(1));
            }
        }

        CodePairing pair() throws Exception {
            TvLimits limits = new TvLimits();
            Socket plain = new Socket(InetAddress.getLoopbackAddress(), server.getLocalPort());
            return new CodePairing(PinnedTls.over(plain, () -> phone, null, limits), plain, phone.certificate(), limits);
        }

        byte[] secret() throws InterruptedException {
            return secrets.poll(5, TimeUnit.SECONDS);
        }

        @Override
        public void close() throws IOException {
            server.close();
        }
    }

    private static ScriptedTv showingACode(String... afterTheSecret) throws Exception {
        String[] answers = new String[3 + afterTheSecret.length];
        answers[0] = REQUEST_ACCEPTED;
        answers[1] = OPTIONS_ACCEPTED;
        answers[2] = CONFIGURATION_ACCEPTED;
        System.arraycopy(afterTheSecret, 0, answers, 3, afterTheSecret.length);
        return new ScriptedTv(answers);
    }

    private static byte[] secretOfThePair(byte[] nonce) throws Exception {
        return FakeAndroidTv.secret(phone.certificate(), television.certificate(), nonce);
    }

    /** The six characters on the screen: the first byte of the secret and the nonce. */
    private static String shown(byte[] secret, byte[] nonce) {
        return ProtoTest.hex(new byte[] { secret[0], nonce[0], nonce[1] }).toUpperCase();
    }

    private static String code(ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    @Test
    public void sendsTheSecretOfBothCertificatesAndKeepsTheOneOfTheTv() throws Exception {
        try (ScriptedTv tv = showingACode(SECRET_ACCEPTED); CodePairing pairing = tv.pair()) {
            byte[] expected = secretOfThePair(NONCE);
            PairedTv paired = pairing.finish(shown(expected, NONCE));
            assertArrayEquals(expected, tv.secret());
            assertEquals(Map.of(PairedTv.CERTIFICATE, PinnedTls.fingerprint(television.certificate())), paired.data());
            assertEquals("TV de Teste", paired.name());
            assertEquals("02:00:5E:10:20:30", paired.mac());
            assertEquals(InetAddress.getLoopbackAddress().getHostAddress(), paired.address());
        }
    }

    @Test
    public void everyOtherCheckByteIsRefusedWithoutSendingAnything() throws Exception {
        try (ScriptedTv tv = showingACode(SECRET_ACCEPTED); CodePairing pairing = tv.pair()) {
            byte[] expected = secretOfThePair(NONCE);
            String right = shown(expected, NONCE);
            for (int other = 1; other < 256; other++) {
                String wrong = String.format("%02X", (expected[0] ^ other) & 0xff) + right.substring(2);
                assertEquals(wrong, TvError.WRONG_CODE, code(() -> pairing.finish(wrong)));
            }
            pairing.finish(right);
            // The first secret the TV reads is the one of the right code.
            assertArrayEquals(expected, tv.secret());
        }
    }

    @Test
    public void tellsAMistypedCodeAndSendsOnlyTheRightOneOnTheSameConnection() throws Exception {
        try (ScriptedTv tv = showingACode(SECRET_ACCEPTED); CodePairing pairing = tv.pair()) {
            byte[] expected = secretOfThePair(NONCE);
            String right = shown(expected, NONCE);
            String wrong = String.format("%02X", (expected[0] ^ 1) & 0xff) + right.substring(2);
            assertFalse(pairing.matches(wrong));
            assertTrue(pairing.matches(right));
            assertNull(tv.secrets.peek());
            pairing.finish(right);
            assertArrayEquals(expected, tv.secret());
            assertNull(tv.secrets.peek());
        }
    }

    @Test
    public void aCodeMadeWithAnotherCertificateOnEitherSideIsRefused() throws Exception {
        // A nonce for which neither wrong pair happens to have the same first byte as the right one.
        byte[] nonce = new byte[2];
        byte[] expected;
        byte[] anotherPhone;
        byte[] anotherTv;
        int attempt = 0;
        do {
            nonce[0] = (byte) (attempt >> 8);
            nonce[1] = (byte) attempt++;
            expected = secretOfThePair(nonce);
            anotherPhone = FakeAndroidTv.secret(stranger.certificate(), television.certificate(), nonce);
            anotherTv = FakeAndroidTv.secret(phone.certificate(), stranger.certificate(), nonce);
        } while (anotherPhone[0] == expected[0] || anotherTv[0] == expected[0]);
        try (ScriptedTv tv = showingACode(SECRET_ACCEPTED); CodePairing pairing = tv.pair()) {
            String ofAnotherPhone = shown(anotherPhone, nonce);
            String ofAnotherTv = shown(anotherTv, nonce);
            assertEquals(TvError.WRONG_CODE, code(() -> pairing.finish(ofAnotherPhone)));
            assertEquals(TvError.WRONG_CODE, code(() -> pairing.finish(ofAnotherTv)));
            pairing.finish(shown(expected, nonce));
            assertArrayEquals(expected, tv.secret());
        }
    }

    @Test
    public void aSecretTheTvRefusesIsAWrongCode() throws Exception {
        try (ScriptedTv tv = showingACode(SECRET_REFUSED); CodePairing pairing = tv.pair()) {
            byte[] expected = secretOfThePair(NONCE);
            assertEquals(TvError.WRONG_CODE, code(() -> pairing.finish(shown(expected, NONCE))));
            assertArrayEquals(expected, tv.secret());
        }
    }

    @Test
    public void aTvThatClosesBeforeShowingTheCodeIsUnreachable() throws Exception {
        String[][] answeredBeforeClosing = { {}, { REQUEST_ACCEPTED }, { REQUEST_ACCEPTED, OPTIONS_ACCEPTED } };
        for (String[] answers : answeredBeforeClosing) {
            try (ScriptedTv tv = new ScriptedTv(answers)) {
                assertEquals(answers.length + " answers", TvError.UNREACHABLE, code(tv::pair));
                assertNull(tv.secrets.peek());
            }
        }
    }

    @Test
    public void aTvThatClosesOnTheSecretEndsThePairing() throws Exception {
        try (ScriptedTv tv = showingACode(); CodePairing pairing = tv.pair()) {
            byte[] expected = secretOfThePair(NONCE);
            assertEquals(TvError.PAIR_CLOSED, code(() -> pairing.finish(shown(expected, NONCE))));
            assertArrayEquals(expected, tv.secret());
        }
    }
}
