package br.uniover.app.tv.adb;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.interfaces.RSAPublicKey;
import java.util.Arrays;
import java.util.Base64;
import org.junit.Before;
import org.junit.Test;

/** The debugging key in the Android Keystore of the device, checked as the ADB service of a TV does it. */
public class KeystoreAdbKeyDeviceTest {

    private static final int BYTES = 256;
    private static final int WORDS = BYTES / 4;
    private static final BigInteger WORD = BigInteger.ONE.shiftLeft(32);
    /** DigestInfo of SHA-1 (RFC 8017, 9.2), written here again on purpose. */
    private static final String SHA1_PREFIX = "3021300906052b0e03021a05000414";

    @Before
    public void startWithoutAKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        store.deleteEntry("uniover.tv.adb");
    }

    @Test
    public void theKeyIsMadeOnceAndStaysInTheKeystore() throws Exception {
        AdbKey first = new KeystoreAdbKey().get();
        AdbKey again = new KeystoreAdbKey().get();
        assertEquals(2048, first.publicKey().getModulus().bitLength());
        assertEquals(first.publicKey().getModulus(), again.publicKey().getModulus());
        assertNull("the private key can be read", first.privateKey().getEncoded());
    }

    @Test
    public void theTvAcceptsTheSignatureOfAToken() throws Exception {
        byte[] token = new byte[20];
        for (int i = 0; i < token.length; i++) {
            token[i] = (byte) (i * 13 + 200);
        }
        RSAPublicKey key = new KeystoreAdbKey().get().publicKey();
        // Another instance signs: the TV knows the key of an earlier run of the app.
        byte[] signature = new KeystoreAdbKey().get().sign(token);
        assertEquals(BYTES, signature.length);
        BigInteger opened = new BigInteger(1, signature).modPow(key.getPublicExponent(), key.getModulus());
        StringBuilder expected = new StringBuilder("0001");
        for (int i = 0; i < BYTES - 3 - SHA1_PREFIX.length() / 2 - token.length; i++) {
            expected.append("ff");
        }
        expected.append("00").append(SHA1_PREFIX).append(String.format("%040x", new BigInteger(1, token)));
        assertEquals(expected.toString(), String.format("%0" + 2 * BYTES + "x", opened));
    }

    @Test
    public void thePublicKeyInTheFormatOfTheProtocolIsTheOneThatSigns() throws Exception {
        AdbKey adb = new KeystoreAdbKey().get();
        String offer = new String(adb.offer(), StandardCharsets.UTF_8);
        assertTrue(offer, offer.endsWith(" UniOver-Phone\0"));
        ByteBuffer key = ByteBuffer.wrap(Base64.getDecoder().decode(offer.substring(0, offer.indexOf(' '))));
        key.order(ByteOrder.LITTLE_ENDIAN);
        assertEquals(3 * 4 + 2 * BYTES, key.remaining());
        BigInteger modulus = adb.publicKey().getModulus();
        assertEquals(WORDS, key.getInt());
        // n0inv * n = -1 (mod 2^32)
        BigInteger inverse = BigInteger.valueOf(key.getInt() & 0xffffffffL);
        assertEquals(WORD.subtract(BigInteger.ONE), inverse.multiply(modulus).mod(WORD));
        assertEquals(modulus, number(key));
        assertEquals(BigInteger.ONE.shiftLeft(2 * 8 * BYTES).mod(modulus), number(key));
        assertEquals(adb.publicKey().getPublicExponent().intValue(), key.getInt());
        assertArrayEquals(adb.offer(), new KeystoreAdbKey().get().offer());
    }

    private static BigInteger number(ByteBuffer from) {
        byte[] little = new byte[BYTES];
        from.get(little);
        byte[] big = Arrays.copyOf(little, BYTES);
        for (int i = 0; i < BYTES; i++) {
            big[i] = little[BYTES - 1 - i];
        }
        return new BigInteger(1, big);
    }
}
