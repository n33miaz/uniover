package br.uniover.app.tv.androidtv;

import java.security.cert.X509Certificate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.security.auth.x500.X500Principal;

/** The name and hardware address an Android TV writes in its certificate: {@code atvremote/../../<name>/<address>}. */
record TvCertificate(String name, String mac) {

    /** Possessive: a repeated group that can go back uses the stack once per character, and the TV chooses the length. */
    private static final Pattern COMMON_NAME = Pattern.compile("(?:^|,)CN=((?:[^,\\\\]|\\\\.)*+)");
    private static final Pattern MAC = Pattern.compile("([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}");

    static TvCertificate of(X509Certificate certificate) {
        Matcher found = COMMON_NAME.matcher(certificate.getSubjectX500Principal().getName(X500Principal.RFC2253));
        String[] parts = found.find() ? found.group(1).replaceAll("\\\\(.)", "$1").split("/") : new String[0];
        if (parts.length < 2) {
            return new TvCertificate(null, null);
        }
        String last = parts[parts.length - 1];
        // Some TVs write only the service and the address: the name is the one of the search.
        String name = parts.length == 2 ? null : parts[parts.length - 2];
        return new TvCertificate(name, MAC.matcher(last).matches() ? last : null);
    }
}
