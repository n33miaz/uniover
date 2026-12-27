package br.uniover.app.tv.roku;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLook;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** What the Roku says about itself. A field that did not come refuses nothing: older systems have fewer of them. */
final class RokuInfo {

    private static final String MODE = "ecp-setting-mode";
    private static final Set<String> BLOCKED_MODES = Set.of("limited", "disabled");
    /** The modes of a Roku that is a TV with the screen off. */
    private static final Set<String> SCREEN_OFF = Set.of("ready", "displayoff", "poweroff");
    static final String POWER_ON = "poweron";
    private static final Pattern MAC = Pattern.compile("([0-9a-f]{2}:){5}[0-9a-f]{2}");
    /** What a card that is not there says. */
    private static final Set<String> NO_CARD = Set.of("00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff");
    private static final Pattern SERIAL = Pattern.compile("[\\x21-\\x7e]{1,64}");

    private final Map<String, String> fields;

    private RokuInfo(Map<String, String> fields) {
        this.fields = fields;
    }

    static RokuInfo read(RokuHttp http) throws TvError {
        RokuHttp.Answer answer = http.get("/query/device-info");
        if (answer.status() == RokuHttp.FORBIDDEN) {
            return new RokuInfo(Map.of(MODE, "limited"));
        }
        List<RokuXml.Item> items = answer.status() == RokuHttp.OK ? RokuXml.read(answer.body(), "device-info") : null;
        if (items == null) {
            throw new TvError(TvError.UNREACHABLE);
        }
        Map<String, String> fields = new HashMap<>();
        for (RokuXml.Item item : items) {
            fields.put(item.name(), item.text());
        }
        return new RokuInfo(fields);
    }

    /** The control by mobile apps is limited or disabled on the Roku. */
    boolean blocked() {
        return BLOCKED_MODES.contains(field(MODE));
    }

    /** {@code null} when it did not say one. */
    String serial() {
        String serial = fields.getOrDefault("serial-number", "");
        return SERIAL.matcher(serial).matches() ? serial : null;
    }

    /** The name the person gave it or, without one, of the model. */
    String name() {
        String own = fields.getOrDefault("user-device-name", "");
        String name = own.isEmpty() ? fields.getOrDefault("friendly-model-name", "") : own;
        return name.isEmpty() ? null : name;
    }

    /** {@code false} only for a player that says it does not change the volume of the TV, and in no field that it does. */
    boolean reachesVolume() {
        Set<String> answers = new HashSet<>();
        answers.add(field("supports-cec-audio-volume-control"));
        answers.add(field("supports-audio-volume-control"));
        return !"false".equals(field("is-tv")) || !answers.contains("false") || answers.contains("true");
    }

    /** Of the card in use. {@code null} when it did not say one, or says that it does not wake by the Wi-Fi it is on. */
    String mac() {
        boolean cable = "ethernet".equals(field("network-type"));
        if (!cable && "false".equals(field("supports-wake-on-wlan"))) {
            return null;
        }
        for (String card : cable ? List.of("ethernet-mac", "wifi-mac") : List.of("wifi-mac", "ethernet-mac")) {
            String mac = field(card).replace('-', ':');
            if (MAC.matcher(mac).matches() && !NO_CARD.contains(mac)) {
                return mac;
            }
        }
        return null;
    }

    /** {@link #POWER_ON} or another one, in lower case; empty when it did not say. */
    String mode() {
        return field("power-mode");
    }

    /** Only of a Roku that is a TV: a player goes on when the TV it is connected to is off. */
    TvLook power() {
        String mode = mode();
        if (!"true".equals(field("is-tv"))) {
            return TvLook.ANSWERS;
        }
        return POWER_ON.equals(mode) ? TvLook.ON : SCREEN_OFF.contains(mode) ? TvLook.STANDBY : TvLook.ANSWERS;
    }

    private String field(String name) {
        return fields.getOrDefault(name, "").toLowerCase(Locale.ROOT);
    }
}
