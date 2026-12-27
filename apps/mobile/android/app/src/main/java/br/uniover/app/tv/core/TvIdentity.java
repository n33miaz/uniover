package br.uniover.app.tv.core;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** Which TV a device is, for one account. The account is part of it, so two accounts never have the same value. */
public final class TvIdentity {

    /** Goes in front of the text: another way of making the value would have another number. */
    private static final String FORMAT = "uniover-tv-1";

    private TvIdentity() {}

    /** SHA-256, in 64 lowercase hexadecimal digits. */
    public static String hash(String account, String family, String identity) throws TvError {
        String text = String.join("\n", FORMAT, account, family, identity);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte one : digest) {
                hex.append(Character.forDigit((one >> 4) & 0xf, 16)).append(Character.forDigit(one & 0xf, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new TvError(TvError.FAILED);
        }
    }
}
