package br.uniover.app.tv.samsung;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;

/** The keys of the remote, by the name Samsung gives them. {@code POWER} is not here: turning off reads the TV first. */
final class SamsungKeys {

    static final String POWER = "KEY_POWER";
    static final Set<String> VOLUME = Set.of("VOLUME_UP", "VOLUME_DOWN", "MUTE");
    private static final Map<String, String> NAMES = names();

    private SamsungKeys() {}

    /** {@code null} when the TV has no such key. */
    static String name(String key) {
        return NAMES.get(key);
    }

    private static Map<String, String> names() {
        Map<String, String> names = new HashMap<>();
        names.put("UP", "KEY_UP");
        names.put("DOWN", "KEY_DOWN");
        names.put("LEFT", "KEY_LEFT");
        names.put("RIGHT", "KEY_RIGHT");
        names.put("OK", "KEY_ENTER");
        names.put("BACK", "KEY_RETURN");
        names.put("HOME", "KEY_HOME");
        names.put("MENU", "KEY_MENU");
        names.put("VOLUME_UP", "KEY_VOLUP");
        names.put("VOLUME_DOWN", "KEY_VOLDOWN");
        names.put("MUTE", "KEY_MUTE");
        names.put("CHANNEL_UP", "KEY_CHUP");
        names.put("CHANNEL_DOWN", "KEY_CHDOWN");
        names.put("PLAY_PAUSE", "KEY_PLAY_PAUSE");
        names.put("PLAY", "KEY_PLAY");
        names.put("PAUSE", "KEY_PAUSE");
        names.put("STOP", "KEY_STOP");
        names.put("REWIND", "KEY_REWIND");
        names.put("FAST_FORWARD", "KEY_FF");
        names.put("MEDIA_NEXT", "KEY_NEXT");
        names.put("MEDIA_PREVIOUS", "KEY_PREVIOUS");
        names.put("INFO", "KEY_INFO");
        names.put("INPUT", "KEY_SOURCE");
        names.put("GUIDE", "KEY_GUIDE");
        names.put("TOOLS", "KEY_TOOLS");
        names.put("CHANNEL_LIST", "KEY_CH_LIST");
        names.put("PREVIOUS_CHANNEL", "KEY_PRECH");
        names.put("EXIT", "KEY_EXIT");
        names.put("RED", "KEY_RED");
        names.put("GREEN", "KEY_GREEN");
        names.put("YELLOW", "KEY_YELLOW");
        names.put("BLUE", "KEY_CYAN");
        names.put("SUBTITLE", "KEY_CAPTION");
        names.put("ASPECT", "KEY_PICTURE_SIZE");
        names.put("SLEEP", "KEY_SLEEP");
        names.put("E_MANUAL", "KEY_EMANUAL");
        for (int digit = 0; digit < 10; digit++) {
            names.put("NUM_" + digit, "KEY_" + digit);
        }
        return names;
    }
}
