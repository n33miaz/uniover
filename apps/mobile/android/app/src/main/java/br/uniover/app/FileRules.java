package br.uniover.app;

import java.util.Locale;
import java.util.Set;

/** What the site may ask the app to save: a plain file name and one of the allowed types. */
final class FileRules {

    private static final int MAX_NAME_LENGTH = 128;

    private FileRules() {}

    static boolean isSafeName(String name) {
        if (name == null || name.trim().isEmpty() || name.length() > MAX_NAME_LENGTH || name.startsWith(".")) {
            return false;
        }
        return name.chars().noneMatch(c -> c == '/' || c == '\\' || Character.isISOControl(c));
    }

    /** The type without its parameters, or {@code null} when it is not one of {@code allowed}. */
    static String allowedType(String mimeType, Set<String> allowed) {
        if (mimeType == null) {
            return null;
        }
        int parameters = mimeType.indexOf(';');
        String type = (parameters < 0 ? mimeType : mimeType.substring(0, parameters)).trim().toLowerCase(Locale.ROOT);
        return allowed.contains(type) ? type : null;
    }
}
