package br.uniover.app.tv.core;

import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** What the page may ask for. Anything outside these lists is refused before it reaches a TV. */
public final class TvRules {

    /** The keys of the agent contract. {@code POWER} is not here: turning off has its own method, which reads the TV first. */
    public static final Set<String> KEYS = keys();
    public static final Set<String> LINK_SCHEMES = Set.of("https", "http", "market", "vnd.youtube");
    public static final Set<String> SETTINGS = Set.of("WIFI", "SETTINGS");

    private static final Pattern CODE = Pattern.compile("[0-9A-F]{6}");
    private static final Pattern LINK = Pattern.compile("([a-zA-Z][a-zA-Z0-9+.-]*):[\\x21-\\x7e]+");
    private static final Pattern ACCOUNT = Pattern.compile("[A-Za-z0-9-]{1,64}");
    private static final int LINK_MAX = 2048;

    private TvRules() {}

    private static Set<String> keys() {
        Set<String> keys = new HashSet<>(
            Set.of(
                "HOME", "BACK", "UP", "DOWN", "LEFT", "RIGHT", "OK",
                "VOLUME_UP", "VOLUME_DOWN", "MUTE", "CHANNEL_UP", "CHANNEL_DOWN",
                "PLAY_PAUSE", "MENU", "MEDIA_NEXT", "MEDIA_PREVIOUS", "INPUT"
            )
        );
        for (int digit = 0; digit < 10; digit++) {
            keys.add("NUM_" + digit);
        }
        return Collections.unmodifiableSet(keys);
    }

    static boolean isCode(String code) {
        return code != null && CODE.matcher(code).matches();
    }

    /** As the site checks the id of an account. */
    public static boolean isAccount(String account) {
        return account != null && ACCOUNT.matcher(account).matches();
    }

    static boolean isLink(String link) {
        if (link == null || link.length() > LINK_MAX) {
            return false;
        }
        Matcher match = LINK.matcher(link);
        return match.matches() && LINK_SCHEMES.contains(match.group(1).toLowerCase(Locale.ROOT));
    }

    /** As in the API: up to {@code max} characters and no control character. */
    static boolean isText(String text, int max) {
        return (
            text != null &&
            text.codePointCount(0, text.length()) <= max &&
            text.codePoints().noneMatch(Character::isISOControl)
        );
    }
}
