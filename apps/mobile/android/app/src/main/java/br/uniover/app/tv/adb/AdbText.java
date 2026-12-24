package br.uniover.app.tv.adb;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * What enters a command and what is read from its output, with the rules of the agent ({@code tv_adb_parsing.py}). TVs mix
 * lines of their own in the output, so each reader looks only for what it knows.
 */
final class AdbText {

    private static final int NAME_MAX = 255;
    private static final String NAME = "[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)++";
    private static final Pattern PACKAGE = Pattern.compile(NAME);
    private static final Pattern ACTIVITY = Pattern.compile("\\.?[A-Za-z_][A-Za-z0-9_$]*(?:\\.[A-Za-z_][A-Za-z0-9_$]*)*+");
    private static final Pattern COMPONENT = Pattern.compile("(" + NAME + ")/(\\S+)");
    private static final Pattern SERIAL = Pattern.compile("[A-Za-z0-9._-]{3,64}");
    private static final Pattern INTERFACE = Pattern.compile("\\d+: .*");
    private static final Pattern ETHER = Pattern.compile("link/ether ((?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2})\\b.*");
    private static final Pattern VOLUME = Pattern.compile("(?i)volume is (\\d{1,4}) in range \\[(\\d{1,4})\\.\\.(\\d{1,4})\\]");
    private static final String MUSIC = "- STREAM_MUSIC:";
    private static final Pattern STREAM = Pattern.compile("(?m)^[ \\t]*+- STREAM_[A-Z_]+:");
    private static final Pattern LEVEL = Pattern.compile("\\(([^()]{1,64})\\) ?: ?(\\d{1,4})");

    private AdbText() {}

    static boolean isPackage(String name) {
        return name != null && name.length() <= NAME_MAX && PACKAGE.matcher(name).matches();
    }

    static boolean isActivity(String name) {
        return name.length() <= NAME_MAX && ACTIVITY.matcher(name).matches();
    }

    private static List<String> lines(String output) {
        return Arrays.stream(output.split("\\r?\\n|\\r")).map(String::trim).filter(line -> !line.isEmpty()).collect(Collectors.toList());
    }

    private static boolean any(String output, Predicate<String> line) {
        return lines(output).stream().anyMatch(line);
    }

    /** The activity that opens each app, in the order of the TV. */
    static Map<String, String> launchable(String output) {
        Map<String, String> found = new LinkedHashMap<>();
        for (String line : lines(output)) {
            Matcher component = COMPONENT.matcher(line);
            if (component.matches() && isPackage(component.group(1))) {
                found.putIfAbsent(component.group(1), component.group(2));
            }
        }
        return found;
    }

    static List<String> packages(String output) {
        List<String> found = new ArrayList<>();
        for (String line : lines(output)) {
            if (line.startsWith("package:")) {
                found.add(line.substring("package:".length()));
            }
        }
        return found;
    }

    /** {@code null} when the TV did not say it. */
    static String serial(String output) {
        List<String> lines = lines(output);
        String last = lines.isEmpty() ? "" : lines.get(lines.size() - 1);
        return SERIAL.matcher(last).matches() ? last : null;
    }

    /** The hardware address of the interface that has {@code address}; {@code null} when there is none. */
    static String mac(String output, String address) {
        String mac = null;
        for (String line : lines(output)) {
            Matcher ether = ETHER.matcher(line);
            if (INTERFACE.matcher(line).matches()) {
                mac = null;
            } else if (ether.matches()) {
                mac = ether.group(1);
            } else if (mac != null && line.startsWith("inet " + address + "/")) {
                return mac;
            }
        }
        return null;
    }

    /** {@code am start} also ends well when it fails: only its words tell. */
    static boolean started(String output) {
        return succeeded(output) && any(output, line -> line.startsWith("Starting:"));
    }

    static boolean injected(String output) {
        return any(output, line -> line.startsWith("Events injected: 1"));
    }

    private static boolean succeeded(String output) {
        return !any(output, line -> line.startsWith("Error") || line.contains("Exception"));
    }

    /** The volume of {@code cmd media_session}, in percent; {@code null} when it is not there. */
    static Integer sessionVolume(String output) {
        Matcher volume = VOLUME.matcher(output);
        return volume.find() ? percent(volume.group(1), volume.group(2), volume.group(3)) : null;
    }

    /** The volume of the music in {@code dumpsys audio}, in percent: the one of the output in use, or the first. */
    static Integer musicVolume(String output) {
        int start = output.indexOf(MUSIC);
        if (start < 0) {
            return null;
        }
        String block = output.substring(start + MUSIC.length());
        Matcher next = STREAM.matcher(block);
        if (next.find()) {
            block = block.substring(0, next.start());
        }
        String min = field(block, "Min");
        String max = field(block, "Max");
        String current = field(block, "Current");
        if (min == null || max == null || current == null || !(min + max).matches("\\d{2,8}")) {
            return null;
        }
        String devices = field(block, "Devices");
        Set<String> active = new HashSet<>();
        for (String device : devices == null ? new String[0] : devices.split(",")) {
            active.add(device.trim().toLowerCase(Locale.ROOT));
        }
        String chosen = null;
        Matcher level = LEVEL.matcher(current);
        while (level.find()) {
            if (active.contains(level.group(1).trim().toLowerCase(Locale.ROOT))) {
                return percent(level.group(2), min, max);
            }
            chosen = chosen == null ? level.group(2) : chosen;
        }
        return chosen == null ? null : percent(chosen, min, max);
    }

    private static String field(String block, String name) {
        for (String line : lines(block)) {
            if (line.startsWith(name + ":")) {
                return line.substring(name.length() + 1).trim();
            }
        }
        return null;
    }

    private static Integer percent(String level, String min, String max) {
        int low = Integer.parseInt(min);
        int high = Integer.parseInt(max);
        int now = Integer.parseInt(level);
        return high <= low || now < low || now > high ? null : Math.round((now - low) * 100f / (high - low));
    }
}
