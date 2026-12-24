package br.uniover.app.tv.androidtv;

import java.util.HashMap;
import java.util.Map;

/** Android key codes of the keys the page may press and of those that type. */
final class RemoteKeys {

    static final int POWER = 26;
    static final int DEL = 67;
    private static final int DIGIT_0 = 7;
    private static final int LETTER_A = 29;
    private static final Map<String, Integer> CODES = codes();

    private RemoteKeys() {}

    private static Map<String, Integer> codes() {
        Map<String, Integer> codes = new HashMap<>();
        codes.put("HOME", 3);
        codes.put("BACK", 4);
        codes.put("UP", 19);
        codes.put("DOWN", 20);
        codes.put("LEFT", 21);
        codes.put("RIGHT", 22);
        codes.put("OK", 23);
        codes.put("VOLUME_UP", 24);
        codes.put("VOLUME_DOWN", 25);
        codes.put("MENU", 82);
        codes.put("PLAY_PAUSE", 85);
        codes.put("MEDIA_NEXT", 87);
        codes.put("MEDIA_PREVIOUS", 88);
        codes.put("MUTE", 164);
        codes.put("CHANNEL_UP", 166);
        codes.put("CHANNEL_DOWN", 167);
        codes.put("INPUT", 178);
        for (int digit = 0; digit < 10; digit++) {
            codes.put("NUM_" + digit, DIGIT_0 + digit);
        }
        return codes;
    }

    /** {@code null} when the TV has no such key. */
    static Integer code(String key) {
        return CODES.get(key);
    }

    /** The key that alone, without shift, types this character; {@code null} when there is none. */
    static Integer typing(int character) {
        if (character >= 'a' && character <= 'z') {
            return LETTER_A + character - 'a';
        }
        if (character >= '0' && character <= '9') {
            return DIGIT_0 + character - '0';
        }
        return switch (character) {
            case ' ' -> 62;
            case '.' -> 56;
            case ',' -> 55;
            case '-' -> 69;
            case '/' -> 76;
            default -> null;
        };
    }
}
