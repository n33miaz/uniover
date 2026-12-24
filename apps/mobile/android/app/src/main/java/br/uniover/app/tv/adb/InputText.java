package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.TvInput;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The hardware inputs in {@code dumpsys tv_input}, with the rules of the agent ({@code tv_adb_inputs.py}): what the TV has
 * ({@code mHardwareList}: type and HDMI port) that also has an input id ({@code mHardwareInputIdMap}). The dump tells neither
 * their names nor which one is on the screen.
 */
final class InputText {

    static final String COMMAND = "dumpsys tv_input";
    private static final Pattern HARDWARE = Pattern.compile(
        "TvInputHardwareInfo \\{id=(\\d{1,9}), type=(\\d{1,3})\\b(?:.*?\\bhdmi_port=(\\d{1,2}))?.*\\}"
    );
    private static final Pattern INPUT_ID = Pattern.compile("(\\d{1,9}): ([A-Za-z0-9._:/$-]{1,255})");
    private static final String ID_MAP = "mHardwareInputIdMap:";
    /** The types of {@code TvInputHardwareInfo}. */
    private static final int TUNER = 2;
    private static final int COMPOSITE = 3;
    private static final int HDMI = 9;
    private static final Map<Integer, String> OTHERS = Map.of(
        4, "S-Video", 5, "SCART", 6, "Component", 7, "VGA", 8, "DVI", 10, "DisplayPort"
    );

    private record Hardware(int type, int port) {}

    private InputText() {}

    static List<TvInput> read(String dump) {
        Map<String, Hardware> hardware = new LinkedHashMap<>();
        Map<String, String> ids = new HashMap<>();
        boolean inMap = false;
        for (String line : AdbText.lines(dump)) {
            Matcher found = HARDWARE.matcher(line);
            Matcher entry = INPUT_ID.matcher(line);
            if (found.matches()) {
                int port = found.group(3) == null ? 0 : Integer.parseInt(found.group(3));
                hardware.put(found.group(1), new Hardware(Integer.parseInt(found.group(2)), port));
            } else if (!Character.isDigit(line.charAt(0))) {
                inMap = line.startsWith(ID_MAP);
            } else if (inMap && entry.matches()) {
                ids.put(entry.group(1), entry.group(2));
            }
        }
        Map<Integer, String> hdmi = new TreeMap<>();
        List<String> av = new ArrayList<>();
        List<TvInput> others = new ArrayList<>();
        String antenna = null;
        for (Map.Entry<String, Hardware> one : hardware.entrySet()) {
            String id = ids.get(one.getKey());
            Hardware what = one.getValue();
            if (id == null) {
                continue;
            }
            if (what.type() == HDMI && what.port() > 0) {
                hdmi.putIfAbsent(what.port(), id);
            } else if (what.type() == COMPOSITE) {
                av.add(id);
            } else if (what.type() == TUNER) {
                antenna = antenna == null ? id : antenna;
            } else if (OTHERS.containsKey(what.type())) {
                others.add(new TvInput(id, "other", null, OTHERS.get(what.type())));
            }
        }
        List<TvInput> inputs = new ArrayList<>();
        hdmi.forEach((port, id) -> inputs.add(new TvInput(id, "hdmi", port, null)));
        for (String id : av) {
            inputs.add(new TvInput(id, "av", av.size() > 1 ? av.indexOf(id) + 1 : null, null));
        }
        inputs.addAll(others);
        if (antenna != null) {
            inputs.add(new TvInput(antenna, "antenna", null, null));
        }
        return inputs.subList(0, Math.min(TvInput.MAX, inputs.size()));
    }

    /** Of the characters an input id may have, the ones {@code Uri.encode} changes. */
    static String encode(String id) {
        return id.replace("/", "%2F").replace(":", "%3A").replace("$", "%24");
    }
}
