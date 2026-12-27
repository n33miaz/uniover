package br.uniover.app.vacuum.tuya;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import javax.crypto.Cipher;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONException;
import org.json.JSONObject;

/** The encryption of version 3.3, which the format fixes, and the text inside it. */
final class TuyaCipher {

    static final int KEY_BYTES = 16;

    private TuyaCipher() {}

    static byte[] seal(byte[] key, String text) throws GeneralSecurityException {
        return run(Cipher.ENCRYPT_MODE, key, text.getBytes(StandardCharsets.UTF_8));
    }

    /** {@code null}: this key does not open it. With a wrong one the end may look right by chance, and the text does not. */
    static String open(byte[] key, byte[] sealed) {
        try {
            return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(run(Cipher.DECRYPT_MODE, key, sealed))).toString();
        } catch (GeneralSecurityException | CharacterCodingException e) {
            return null;
        }
    }

    private static byte[] run(int mode, byte[] key, byte[] bytes) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/ECB/PKCS5Padding");
        cipher.init(mode, new SecretKeySpec(key, "AES"));
        return cipher.doFinal(bytes);
    }

    /** {@code null} when it is not an object. */
    static JSONObject json(String text) {
        try {
            return new JSONObject(text);
        } catch (JSONException | StackOverflowError e) {
            // The reader calls itself at each level, and the levels are of who wrote the text.
            return null;
        }
    }
}
