package br.uniover.app;

import android.content.Intent;
import android.net.Uri;
import java.util.Collections;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Turns a share from another app into an address of the site's own share page. The intent is untrusted: only the
 * subject, title and text of a plain text share are read, and they only ever become encoded query values.
 */
final class ShareRules {

    /** Address and parameter names of {@code share_target} in the web manifest. */
    static final String SHARE_PATH = "/videos/compartilhar";
    static final String TITLE_PARAM = "title";
    static final String TEXT_PARAM = "text";
    static final String URL_PARAM = "url";

    /** The limit the web share page applies to each field ({@code MAX_SHARE_PARAM_LENGTH}). */
    static final int MAX_FIELD_LENGTH = 4096;

    private static final Set<String> TYPES = Collections.singleton("text/plain");
    private static final Pattern ONLY_A_LINK = Pattern.compile("https?://\\S+", Pattern.CASE_INSENSITIVE);

    private ShareRules() {}

    /** The address to open, or {@code null} when the intent is not a new share with some text in it. */
    static String shareUrl(String siteOrigin, Intent intent) {
        if (
            intent == null ||
            !Intent.ACTION_SEND.equals(intent.getAction()) ||
            FileRules.allowedType(intent.getType(), TYPES) == null ||
            // Reopening the app from the recent apps list delivers the old share again.
            (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
        ) {
            return null;
        }
        String title;
        String text;
        try {
            title = field(intent, Intent.EXTRA_SUBJECT);
            if (title == null) {
                title = field(intent, Intent.EXTRA_TITLE);
            }
            text = field(intent, Intent.EXTRA_TEXT);
        } catch (RuntimeException e) {
            // Extras that cannot be unpacked, such as an object of a class this app does not have.
            return null;
        }
        if (title == null && text == null) {
            return null;
        }
        Uri.Builder url = Uri.parse(siteOrigin).buildUpon().path(SHARE_PATH).clearQuery().fragment(null);
        if (title != null) {
            url.appendQueryParameter(TITLE_PARAM, cut(title));
        }
        if (text != null) {
            // Android has no field for a link: it arrives as the text.
            boolean link = ONLY_A_LINK.matcher(text).matches();
            url.appendQueryParameter(link ? URL_PARAM : TEXT_PARAM, cut(text));
        }
        return url.build().toString();
    }

    private static String field(Intent intent, String extra) {
        CharSequence value = intent.getCharSequenceExtra(extra);
        String text = value == null ? "" : value.toString().trim();
        return text.isEmpty() ? null : text;
    }

    /** Cuts at the limit without leaving half of a surrogate pair, as the web does. */
    private static String cut(String value) {
        if (value.length() <= MAX_FIELD_LENGTH) {
            return value;
        }
        boolean splitsPair = Character.isSurrogatePair(value.charAt(MAX_FIELD_LENGTH - 1), value.charAt(MAX_FIELD_LENGTH));
        return value.substring(0, splitsPair ? MAX_FIELD_LENGTH - 1 : MAX_FIELD_LENGTH);
    }
}
