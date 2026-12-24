package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * The TV Livre app, only from the release of the project. It leaves this class with the size, the hash, the package and the
 * signer checked; the hash finds a damaged download, the signer proves whose it is.
 */
final class ReleaseApk {

    static final String RELEASE = "https://github.com/n33miaz/uniover/releases/latest/download";
    /** SHA-256 of the certificate of the project ({@code apps/tv-launcher/signing-cert.sha256}). */
    static final String SIGNER = "f782151a18e6bc3ff22a201ff558fd833feb2120182034a3dec6aeab41b12bfc";
    private static final String FILE = "uniover-launcher.apk";
    private static final int HASH_FILE_MAX = 1024;
    private static final Pattern HASH = Pattern.compile("[0-9a-f]{64}");
    private static final byte[] ZIP = { 'P', 'K', 3, 4 };
    private static final Pattern VERSION = Pattern.compile(
        "/releases/download/v([0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6})/" + Pattern.quote(FILE) + "$"
    );

    /** What Android reads in an APK; {@code signers} are the SHA-256 of the certificates that sign it now. */
    record Details(String name, long versionCode, Set<String> signers) {}

    interface Reader {
        /** {@code null}: Android does not take it for an APK, or its signature does not match its content. */
        Details read(byte[] apk);
    }

    interface Web {
        InputStream open(String address) throws IOException;

        /** Where the address leads, without going there; {@code null} when it leads nowhere. */
        String location(String address) throws IOException;
    }

    private final String base;
    private final Web web;
    private final Reader reader;
    private final TvLimits limits;

    ReleaseApk(String base, Web web, Reader reader, TvLimits limits) {
        if (!base.startsWith("https://")) {
            throw new IllegalArgumentException("not https");
        }
        this.base = base;
        this.web = web;
        this.reader = reader;
        this.limits = limits;
    }

    LauncherApk fetch() throws TvError {
        String hash = new String(download(FILE + ".sha256", HASH_FILE_MAX), StandardCharsets.UTF_8)
            .trim()
            .split("\\s", 2)[0].toLowerCase(Locale.ROOT);
        if (!HASH.matcher(hash).matches()) {
            throw new TvError(LivreCodes.APK_DOWNLOAD);
        }
        byte[] content = download(FILE, limits.launcherMaxBytes);
        if (!sha256(content).equals(hash)) {
            throw new TvError(LivreCodes.APK_HASH_MISMATCH);
        }
        Details details = isZip(content) ? reader.read(content) : null;
        if (details == null || !Livre.PACKAGE.equals(details.name())) {
            throw new TvError(LivreCodes.APK_INVALID);
        }
        if (!details.signers().equals(Set.of(SIGNER))) {
            throw new TvError(LivreCodes.APK_SIGNER_MISMATCH);
        }
        return new LauncherApk(content, details.versionCode());
    }

    /** {@code null} when the release does not tell it. */
    String publishedVersion() {
        try {
            String location = web.location(base + "/" + FILE);
            return location == null ? null : ToolText.find(VERSION, location);
        } catch (IOException e) {
            return null;
        }
    }

    private byte[] download(String file, int max) throws TvError {
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(limits.downloadMs);
        ByteArrayOutputStream content = new ByteArrayOutputStream();
        try (InputStream in = web.open(base + "/" + file)) {
            byte[] part = new byte[16 * 1024];
            for (int count = in.read(part); count >= 0; count = in.read(part)) {
                content.write(part, 0, count);
                if (content.size() > max) {
                    throw new TvError(LivreCodes.APK_INVALID);
                }
                if (System.nanoTime() > until) {
                    throw new IOException("too slow");
                }
            }
            return content.toByteArray();
        } catch (IOException e) {
            throw new TvError(LivreCodes.APK_DOWNLOAD);
        }
    }

    private static boolean isZip(byte[] content) {
        for (int at = 0; at < ZIP.length; at++) {
            if (content.length <= at || content[at] != ZIP[at]) {
                return false;
            }
        }
        return true;
    }

    static String sha256(byte[] content) {
        try {
            StringBuilder hex = new StringBuilder();
            for (byte part : MessageDigest.getInstance("SHA-256").digest(content)) {
                hex.append(Character.forDigit((part >> 4) & 0xf, 16)).append(Character.forDigit(part & 0xf, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
