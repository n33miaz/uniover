package br.uniover.app.tv.androidtv;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.Signature;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/** The smallest self-signed RSA certificate, for a key made outside the Android Keystore (which makes its own). */
final class SelfSigned {

    private static final long DAY_MS = 24L * 60 * 60 * 1000;
    private static final long YEARS_20_MS = 20 * 365 * DAY_MS;
    /** sha256WithRSAEncryption. */
    private static final byte[] ALGORITHM = {
        0x30, 0x0d, 0x06, 0x09, 0x2a, (byte) 0x86, 0x48, (byte) 0x86, (byte) 0xf7, 0x0d, 0x01, 0x01, 0x0b, 0x05, 0x00,
    };
    private static final byte[] COMMON_NAME = { 0x06, 0x03, 0x55, 0x04, 0x03 };
    private static final int SEQUENCE = 0x30;
    private static final int SET = 0x31;
    private static final int INTEGER = 0x02;
    private static final int BIT_STRING = 0x03;
    private static final int UTF8 = 0x0c;
    private static final int GENERALIZED_TIME = 0x18;
    private static final int VERSION = 0xa0;

    private SelfSigned() {}

    static X509Certificate create(KeyPair pair, String commonName, long now) throws GeneralSecurityException {
        byte[] name = der(
            SEQUENCE,
            der(SET, der(SEQUENCE, COMMON_NAME, der(UTF8, commonName.getBytes(StandardCharsets.UTF_8))))
        );
        byte[] body = der(
            SEQUENCE,
            der(VERSION, der(INTEGER, new byte[] { 2 })),
            der(INTEGER, BigInteger.valueOf(now).toByteArray()),
            ALGORITHM,
            name,
            // A day of slack: the clock of the TV may be behind.
            der(SEQUENCE, time(now - DAY_MS), time(now + YEARS_20_MS)),
            name,
            pair.getPublic().getEncoded()
        );
        Signature signer = Signature.getInstance("SHA256withRSA");
        signer.initSign(pair.getPrivate());
        signer.update(body);
        byte[] certificate = der(SEQUENCE, body, ALGORITHM, der(BIT_STRING, new byte[] { 0 }, signer.sign()));
        return parse(certificate);
    }

    static X509Certificate parse(byte[] encoded) throws GeneralSecurityException {
        return (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(
            new ByteArrayInputStream(encoded)
        );
    }

    private static byte[] time(long at) {
        SimpleDateFormat format = new SimpleDateFormat("yyyyMMddHHmmss'Z'", Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return der(GENERALIZED_TIME, format.format(new Date(at)).getBytes(StandardCharsets.US_ASCII));
    }

    private static byte[] der(int tag, byte[]... parts) {
        int length = 0;
        for (byte[] part : parts) {
            length += part.length;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(tag);
        if (length < 0x80) {
            out.write(length);
        } else {
            byte[] size = BigInteger.valueOf(length).toByteArray();
            int skip = size[0] == 0 ? 1 : 0;
            out.write(0x80 | (size.length - skip));
            out.write(size, skip, size.length - skip);
        }
        for (byte[] part : parts) {
            out.write(part, 0, part.length);
        }
        return out.toByteArray();
    }
}
