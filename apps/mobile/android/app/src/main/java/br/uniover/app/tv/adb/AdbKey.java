package br.uniover.app.tv.adb;

import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.interfaces.RSAPublicKey;
import java.util.Base64;

/** Who this phone is for the debugging port of a TV: an RSA key of 2048 bits. */
record AdbKey(PrivateKey privateKey, RSAPublicKey publicKey) {

    static final int BITS = 2048;
    /** The name the TV keeps beside the key. */
    private static final String NAME = "UniOver-Phone";
    private static final int WORD_BITS = 32;
    /** The start of a PKCS #1 block with a SHA-1 digest: the protocol signs its 20 bytes as if they were one. */
    private static final byte[] SHA1 = {
        0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14,
    };

    /** Where the key is kept. The same one comes back in every run, until the app is removed. */
    interface Source {
        AdbKey get() throws GeneralSecurityException;
    }

    byte[] sign(byte[] token) throws GeneralSecurityException {
        Signature signature = Signature.getInstance("NONEwithRSA");
        signature.initSign(privateKey);
        signature.update(SHA1);
        signature.update(token);
        return signature.sign();
    }

    /**
     * The public key as the TV stores it (AOSP, {@code android_pubkey_encode}): size in words, -1/n mod 2^32, the modulus,
     * R^2 mod n and the exponent, all from the last byte, in base 64 and with a name.
     */
    byte[] offer() {
        BigInteger modulus = publicKey.getModulus();
        BigInteger word = BigInteger.ONE.shiftLeft(WORD_BITS);
        ByteBuffer key = ByteBuffer.allocate(3 * 4 + 2 * BITS / 8).order(ByteOrder.LITTLE_ENDIAN);
        key.putInt(BITS / WORD_BITS);
        key.putInt(modulus.modInverse(word).negate().intValue());
        key.put(reversed(modulus));
        key.put(reversed(BigInteger.ONE.shiftLeft(2 * BITS).mod(modulus)));
        key.putInt(publicKey.getPublicExponent().intValue());
        return (Base64.getEncoder().encodeToString(key.array()) + " " + NAME + "\0").getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] reversed(BigInteger number) {
        byte[] bytes = number.toByteArray();
        byte[] all = new byte[BITS / 8];
        for (int at = 0; at < all.length && at < bytes.length; at++) {
            all[at] = bytes[bytes.length - 1 - at];
        }
        return all;
    }

    @Override
    public String toString() {
        return "AdbKey";
    }
}
