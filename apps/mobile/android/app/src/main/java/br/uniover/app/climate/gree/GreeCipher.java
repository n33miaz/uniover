package br.uniover.app.climate.gree;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The two encryptions of the protocol. Both start with a key that every unit shares, and then use the one the unit gives. The
 * unit chooses the algorithm. The nonce of GCM is a constant of its firmware: a message does not carry it, so a unit does not
 * open one made with another nonce. Nothing else in the app uses them.
 *
 * @see <a href="https://github.com/cmroche/greeclimate/blob/master/greeclimate/cipher.py">A public source of the protocol</a>
 */
enum GreeCipher {
    ECB("AES/ECB/PKCS5Padding", "a3K8Bx%2r8Y7#xDh"),
    /** Since about 2023. The message has a {@code tag} beside its {@code pack}. */
    GCM("AES/GCM/NoPadding", "{yxAHAY_Lm6pbC/<");

    private static final int TAG_BYTES = 16;
    private static final byte[] NONCE = { 0x54, 0x40, 0x78, 0x44, 0x49, 0x67, 0x5a, 0x51, 0x6c, 0x5e, 0x63, 0x13 };
    private static final byte[] EXTRA = "qualcomm-test".getBytes(StandardCharsets.US_ASCII);

    final String shared;
    private final String algorithm;

    GreeCipher(String algorithm, String shared) {
        this.algorithm = algorithm;
        this.shared = shared;
    }

    /** The part of a message that carries {@code content}. */
    JSONObject seal(JSONObject content, String key) throws JSONException, GeneralSecurityException {
        byte[] sealed = run(Cipher.ENCRYPT_MODE, key, GreeText.of(content).getBytes(StandardCharsets.UTF_8));
        int end = this == GCM ? sealed.length - TAG_BYTES : sealed.length;
        JSONObject message = new JSONObject().put("pack", Base64.getEncoder().encodeToString(Arrays.copyOf(sealed, end)));
        if (this == GCM) {
            message.put("tag", Base64.getEncoder().encodeToString(Arrays.copyOfRange(sealed, end, sealed.length)));
        }
        return message;
    }

    static GreeCipher of(JSONObject message) {
        return message.has("tag") ? GCM : ECB;
    }

    /** {@code null} when the message does not open with this encryption and this key. */
    JSONObject open(JSONObject message, String key) {
        if (of(message) != this) {
            return null;
        }
        try {
            byte[] pack = Base64.getDecoder().decode(message.getString("pack"));
            byte[] tag = Base64.getDecoder().decode(message.optString("tag"));
            byte[] sealed = Arrays.copyOf(pack, pack.length + tag.length);
            System.arraycopy(tag, 0, sealed, pack.length, tag.length);
            return new JSONObject(new String(run(Cipher.DECRYPT_MODE, key, sealed), StandardCharsets.UTF_8));
        } catch (JSONException | GeneralSecurityException | IllegalArgumentException e) {
            return null;
        }
    }

    private byte[] run(int mode, String key, byte[] bytes) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance(algorithm);
        SecretKeySpec secret = new SecretKeySpec(key.getBytes(StandardCharsets.US_ASCII), "AES");
        if (this == GCM) {
            cipher.init(mode, secret, new GCMParameterSpec(TAG_BYTES * Byte.SIZE, NONCE));
            cipher.updateAAD(EXTRA);
        } else {
            cipher.init(mode, secret);
        }
        return cipher.doFinal(bytes);
    }
}
