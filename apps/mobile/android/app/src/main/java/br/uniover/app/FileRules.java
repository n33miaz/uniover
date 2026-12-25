package br.uniover.app;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/** What the site may ask the app to save: a plain file name, and a type. */
final class FileRules {

    /** The type of a file that nobody knows how to open. */
    static final String UNKNOWN_TYPE = "application/octet-stream";

    private static final int MAX_NAME_LENGTH = 128;
    /** The file systems of Android count bytes. */
    private static final int MAX_NAME_BYTES = 255;
    /** Longer than this after the last dot is part of the name. */
    private static final int MAX_EXTENSION_LENGTH = 20;
    private static final Pattern TYPE = Pattern.compile("[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}");

    private FileRules() {}

    static boolean isSafeName(String name) {
        if (name == null || name.trim().isEmpty() || name.length() > MAX_NAME_LENGTH || name.startsWith(".")) {
            return false;
        }
        return name.chars().noneMatch(c -> c == '/' || c == '\\' || Character.isISOControl(c));
    }

    /** The type without its parameters, or {@code null} when it is not one of {@code allowed}. */
    static String allowedType(String mimeType, Set<String> allowed) {
        String type = plainType(mimeType);
        return type != null && allowed.contains(type) ? type : null;
    }

    /** Any well formed type, without its parameters; the one of an unknown file for everything else. */
    static String anyType(String mimeType) {
        String type = plainType(mimeType);
        return type != null && TYPE.matcher(type).matches() ? type : UNKNOWN_TYPE;
    }

    /**
     * The name as this phone can keep it: a long one is cut before its extension, and one that begins with a dot would be
     * hidden. {@code null} when it is not a plain file name.
     */
    static String fittingName(String name) {
        if (name == null) {
            return null;
        }
        String visible = name.startsWith(".") ? "_" + name : name;
        int dot = visible.lastIndexOf('.');
        String extension = dot > 0 && visible.length() - dot <= MAX_EXTENSION_LENGTH ? visible.substring(dot) : "";
        String stem = visible.substring(0, visible.length() - extension.length());
        if (stem.length() + extension.length() > MAX_NAME_LENGTH) {
            stem = withoutHalfCharacter(stem.substring(0, MAX_NAME_LENGTH - extension.length()));
        }
        while (!stem.isEmpty() && (stem + extension).getBytes(StandardCharsets.UTF_8).length > MAX_NAME_BYTES) {
            stem = withoutHalfCharacter(stem.substring(0, stem.length() - 1));
        }
        String fitting = stem + extension;
        return isSafeName(fitting) ? fitting : null;
    }

    private static String withoutHalfCharacter(String text) {
        boolean half = !text.isEmpty() && Character.isHighSurrogate(text.charAt(text.length() - 1));
        return half ? text.substring(0, text.length() - 1) : text;
    }

    private static String plainType(String mimeType) {
        if (mimeType == null) {
            return null;
        }
        int parameters = mimeType.indexOf(';');
        return (parameters < 0 ? mimeType : mimeType.substring(0, parameters)).trim().toLowerCase(Locale.ROOT);
    }
}
