package br.uniover.app.vacuum.tuya;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONException;
import org.json.JSONObject;

/** What a device of any version says of itself to the whole network. Adapted from tinytuya: see {@link TuyaFrame}. */
final class TuyaAnnouncement {

    static final String DEVICE = "device";
    static final String VERSION = "version";
    static final String PRODUCT = "product";

    private static final Map<String, String> FIELDS = Map.of("gwId", DEVICE, "version", VERSION, "productKey", PRODUCT);
    private static final Pattern PLAIN = Pattern.compile("[A-Za-z0-9_.-]{1,64}");
    /** The same for every device and published: it hides nothing, it only is the format. */
    private static final byte[] KEY = md5("yGAdlopoPVldABfn");

    /** Version 3.5: prefix, unknown, sequence, command and length; then nonce, content, tag and suffix. */
    private static final int PREFIX_35 = 0x6699;
    private static final int SUFFIX_35 = 0x9966;
    private static final int HEADER_35_BYTES = 18;
    private static final int PREFIX_BYTES = 4;
    private static final int NONCE_BYTES = 12;
    private static final int TAG_BYTES = 16;
    private static final int ASK = 0x25;

    private TuyaAnnouncement() {}

    private static byte[] md5(String text) {
        try {
            return MessageDigest.getInstance("MD5").digest(text.getBytes(StandardCharsets.US_ASCII));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The {@link #DEVICE} and, when it says them, the others; {@code null} when the message is broken or of something else. */
    static Map<String, String> read(byte[] message) {
        String text = text(message);
        JSONObject fields = text == null ? null : TuyaCipher.json(text);
        Map<String, String> said = new HashMap<>();
        FIELDS.forEach((name, as) -> {
            if (fields != null && fields.opt(name) instanceof String value && PLAIN.matcher(value).matches()) {
                said.put(as, value);
            }
        });
        return said.containsKey(DEVICE) ? said : null;
    }

    private static String text(byte[] message) {
        try {
            int prefix = message.length < HEADER_35_BYTES ? 0 : ByteBuffer.wrap(message).getInt();
            if (prefix == PREFIX_35) {
                return open35(message);
            }
            byte[] body = prefix == TuyaFrame.PREFIX ? TuyaFrame.read(new ByteArrayInputStream(message)).body() : message;
            return body.length > 0 && body[0] == '{' ? new String(body, StandardCharsets.UTF_8) : TuyaCipher.open(KEY, body);
        } catch (IOException | GeneralSecurityException e) {
            return null;
        }
    }

    private static String open35(byte[] message) throws IOException, GeneralSecurityException {
        ByteBuffer fields = ByteBuffer.wrap(message);
        int length = fields.getInt(HEADER_35_BYTES - Integer.BYTES);
        if (length < NONCE_BYTES + TAG_BYTES || length > message.length - HEADER_35_BYTES - Integer.BYTES) {
            throw new IOException("not a message");
        }
        if (fields.getInt(HEADER_35_BYTES + length) != SUFFIX_35) {
            throw new IOException("a broken message");
        }
        Cipher cipher = cipher35(Cipher.DECRYPT_MODE, message);
        byte[] plain = cipher.doFinal(message, HEADER_35_BYTES + NONCE_BYTES, length - NONCE_BYTES);
        // Some devices put a code before the content, and zeros after it.
        int start = plain.length > Integer.BYTES && plain[0] != '{' ? Integer.BYTES : 0;
        return new String(plain, start, plain.length - start, StandardCharsets.UTF_8).trim();
    }

    /** {@code message} has the header and the nonce already. */
    private static Cipher cipher35(int mode, byte[] message) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        GCMParameterSpec nonce = new GCMParameterSpec(TAG_BYTES * Byte.SIZE, message, HEADER_35_BYTES, NONCE_BYTES);
        cipher.init(mode, new SecretKeySpec(KEY, "AES"), nonce);
        cipher.updateAAD(message, PREFIX_BYTES, HEADER_35_BYTES - PREFIX_BYTES);
        return cipher;
    }

    /** Asks the devices of version 3.5, which do not announce themselves. {@code own}: the address of the phone. */
    static byte[] question(InetAddress own) throws GeneralSecurityException {
        byte[] text;
        try {
            text = new JSONObject().put("from", "app").put("ip", own.getHostAddress()).toString().getBytes(StandardCharsets.UTF_8);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        int length = NONCE_BYTES + text.length + TAG_BYTES;
        byte[] nonce = new byte[NONCE_BYTES];
        new SecureRandom().nextBytes(nonce);
        ByteBuffer message = ByteBuffer.allocate(HEADER_35_BYTES + length + Integer.BYTES);
        message.putInt(PREFIX_35).putShort((short) 0).putInt(0).putInt(ASK).putInt(length).put(nonce);
        message.put(cipher35(Cipher.ENCRYPT_MODE, message.array()).doFinal(text));
        return message.putInt(SUFFIX_35).array();
    }
}
