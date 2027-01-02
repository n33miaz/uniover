package br.uniover.app.seal;

import br.uniover.app.tv.core.TvError;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECFieldFp;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.Locale;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * One delivery of a secret of this phone to one PC: its code, and the text that only this PC opens. The parameters are the ones of
 * "A chave selada" in {@code contracts/README.md}.
 */
public final class KeySeal {

    /**
     * What a seal is for. {@code format}: the first line of its text, so one made for a purpose does not open for another.
     * {@code thing}: the form of the id of what is given.
     */
    public record Purpose(String format, Pattern thing) {}

    private static final String CURVE = "secp256r1";
    private static final String HMAC = "HmacSHA256";
    private static final Pattern AGENT = Pattern.compile("[a-z0-9][a-z0-9-]{0,39}");
    private static final Pattern UUID = Pattern.compile("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    /** Base32 of Crockford. */
    private static final String DIGITS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    private static final int CODE_DIGITS = 16;
    private static final int CODE_BYTES = 10;
    private static final int COORDINATE_BYTES = 32;
    private static final int POINT_BYTES = 1 + 2 * COORDINATE_BYTES;
    /** Of a point in base64, with its padding. */
    private static final int POINT_TEXT = ((POINT_BYTES + 2) / 3) * 4;
    /** The first byte of a point without compression. */
    private static final byte WHOLE = 4;
    private static final int NONCE_BYTES = 12;
    private static final int TAG_BITS = 128;

    private final String delivery;
    private final byte[] text;
    private final PublicKey pc;
    private final String code;

    /** As the PC and the API say them, in the form of the contract. Anything else is {@link TvError#INVALID}. */
    public KeySeal(Purpose purpose, String agentId, String thingId, String transferId, String publicKey) throws TvError {
        // The length first: a text of any size would be copied several times below.
        if (publicKey == null || publicKey.length() != POINT_TEXT) {
            throw new TvError(TvError.INVALID);
        }
        if (!is(AGENT, agentId) || !is(purpose.thing(), thingId) || !is(UUID, transferId)) {
            throw new TvError(TvError.INVALID);
        }
        delivery = transferId;
        text = String.join("\n", purpose.format(), agentId, thingId, transferId, publicKey).getBytes(StandardCharsets.UTF_8);
        try {
            byte[] point = Base64.getDecoder().decode(publicKey);
            // The PC has the text with its own base64: another one of the same bytes would give another code.
            if (!Base64.getEncoder().encodeToString(point).equals(publicKey)) {
                throw new TvError(TvError.INVALID);
            }
            pc = point(point);
            code = code(MessageDigest.getInstance("SHA-256").digest(text));
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            throw new TvError(TvError.INVALID);
        }
    }

    /** The id of this delivery, the same in each window that asks for its code. */
    String delivery() {
        return delivery;
    }

    private static boolean is(Pattern shape, String value) {
        return value != null && shape.matcher(value).matches();
    }

    // --- the code -----------------------------------------------------------------------------------

    private static String code(byte[] hash) {
        BigInteger bits = new BigInteger(1, Arrays.copyOf(hash, CODE_BYTES));
        StringBuilder code = new StringBuilder();
        for (int digit = CODE_DIGITS - 1; digit >= 0; digit--) {
            code.append(DIGITS.charAt(bits.shiftRight(digit * 5).intValue() & 31));
        }
        return code.toString();
    }

    /** Whether a person who read the code on the PC typed this. */
    boolean isCode(String typed) {
        String plain = typed.replaceAll("[\\s-]", "").toUpperCase(Locale.ROOT);
        return code.equals(plain.replace('O', '0').replace('I', '1').replace('L', '1'));
    }

    // --- the seal -----------------------------------------------------------------------------------

    /** Each one has a new pair and a new nonce. */
    public String seal(String content) throws TvError {
        try {
            SecureRandom random = new SecureRandom();
            KeyPairGenerator pairs = KeyPairGenerator.getInstance("EC");
            pairs.initialize(new ECGenParameterSpec(CURVE), random);
            byte[] nonce = new byte[NONCE_BYTES];
            random.nextBytes(nonce);
            return seal(content, pairs.generateKeyPair(), nonce);
        } catch (GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    /** With a given pair and nonce, only for the vectors of the contract. */
    String seal(String content, KeyPair once, byte[] nonce) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secret(once.getPrivate(), pc, text), new GCMParameterSpec(TAG_BITS, nonce));
        cipher.updateAAD(text);
        byte[] closed = cipher.doFinal(content.getBytes(StandardCharsets.UTF_8));
        ByteBuffer sealed = ByteBuffer.allocate(POINT_BYTES + NONCE_BYTES + closed.length);
        sealed.put(bytes(((ECPublicKey) once.getPublic()).getW())).put(nonce).put(closed);
        return Base64.getEncoder().encodeToString(sealed.array());
    }

    /** ECDH and one block of HKDF-SHA256 with an empty salt, which is the same as 32 bytes zero. */
    static SecretKeySpec secret(PrivateKey own, PublicKey other, byte[] info) throws GeneralSecurityException {
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(own);
        agreement.doPhase(other, true);
        Mac mac = Mac.getInstance(HMAC);
        mac.init(new SecretKeySpec(new byte[mac.getMacLength()], HMAC));
        mac.init(new SecretKeySpec(mac.doFinal(agreement.generateSecret()), HMAC));
        mac.update(info);
        return new SecretKeySpec(mac.doFinal(new byte[] { 1 }), "AES");
    }

    // --- the curve ----------------------------------------------------------------------------------

    static ECParameterSpec curve() throws GeneralSecurityException {
        AlgorithmParameters curve = AlgorithmParameters.getInstance("EC");
        curve.init(new ECGenParameterSpec(CURVE));
        return curve.getParameterSpec(ECParameterSpec.class);
    }

    /** Checked here, before any window opens, and not left to the provider of the key. */
    static PublicKey point(byte[] bytes) throws GeneralSecurityException, TvError {
        if (bytes.length != POINT_BYTES || bytes[0] != WHOLE) {
            throw new TvError(TvError.INVALID);
        }
        BigInteger x = new BigInteger(1, Arrays.copyOfRange(bytes, 1, 1 + COORDINATE_BYTES));
        BigInteger y = new BigInteger(1, Arrays.copyOfRange(bytes, 1 + COORDINATE_BYTES, POINT_BYTES));
        ECParameterSpec curve = curve();
        BigInteger prime = ((ECFieldFp) curve.getCurve().getField()).getP();
        BigInteger right = x.pow(2).add(curve.getCurve().getA()).multiply(x).add(curve.getCurve().getB()).mod(prime);
        if (x.compareTo(prime) >= 0 || y.compareTo(prime) >= 0 || !y.pow(2).mod(prime).equals(right)) {
            throw new TvError(TvError.INVALID);
        }
        return KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(new ECPoint(x, y), curve));
    }

    private static byte[] bytes(ECPoint point) {
        byte[] bytes = new byte[POINT_BYTES];
        bytes[0] = WHOLE;
        put(point.getAffineX(), bytes, 1 + COORDINATE_BYTES);
        put(point.getAffineY(), bytes, POINT_BYTES);
        return bytes;
    }

    /** The number ends before {@code end}: its own bytes may be fewer than a coordinate has, or one more, for the sign. */
    private static void put(BigInteger number, byte[] bytes, int end) {
        byte[] own = number.toByteArray();
        int length = Math.min(own.length, COORDINATE_BYTES);
        System.arraycopy(own, own.length - length, bytes, end - length, length);
    }
}
