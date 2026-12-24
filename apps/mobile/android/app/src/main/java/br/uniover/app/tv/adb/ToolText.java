package br.uniover.app.tv.adb;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/** What the tasks read from the output of a TV, with the rules of the agent ({@code tv_adb_parsing.py} and {@code livre.py}). */
final class ToolText {

    private static final List<String> NOISE = List.of("Init wrapper sys mutex", "open mma dev failed");
    private static final Pattern MEMORY = Pattern.compile("(?i)MemAvailable:\\s+(\\d{1,12})\\s*kB\\b.*");
    private static final Pattern COMPONENT = Pattern.compile("([A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)++)/\\.?[A-Za-z0-9_.$]+");
    private static final int KB_IN_MB = 1024;

    private ToolText() {}

    /** Some TVs write lines of their own before every answer. */
    static List<String> lines(String output) {
        return AdbText.lines(output)
            .stream()
            .filter(line -> NOISE.stream().noneMatch(line::startsWith))
            .collect(Collectors.toList());
    }

    /** {@code null} when the TV did not tell it. */
    static Integer memoryMb(String output) {
        for (String line : lines(output)) {
            Matcher memory = MEMORY.matcher(line);
            if (memory.matches()) {
                return (int) (Long.parseLong(memory.group(1)) / KB_IN_MB);
            }
        }
        return null;
    }

    /** The packages of a setting that lists components ({@code name/Class:name2/Class2}); empty for one that is not set. */
    static Set<String> componentPackages(String output) {
        Set<String> found = new LinkedHashSet<>();
        List<String> lines = lines(output);
        for (String component : lines.isEmpty() ? new String[0] : lines.get(0).split(":")) {
            String name = component.split("/", 2)[0].trim();
            if (AdbText.isPackage(name)) {
                found.add(name);
            }
        }
        return found;
    }

    /** The packages with a live process, from {@code ps -A}: a process {@code name:part} counts for its package. */
    static Set<String> running(String output) {
        Set<String> found = new LinkedHashSet<>();
        for (String line : lines(output)) {
            String name = line.substring(line.lastIndexOf(' ') + 1).split(":", 2)[0];
            if (AdbText.isPackage(name)) {
                found.add(name);
            }
        }
        return found;
    }

    /** The components that stand alone in a line, in order and without repeating. */
    static List<String> components(String output) {
        return lines(output).stream().filter(ToolText::isComponent).distinct().collect(Collectors.toCollection(ArrayList::new));
    }

    static boolean isComponent(String text) {
        return COMPONENT.matcher(text).matches();
    }

    static String packageOf(String component) {
        return component == null ? null : component.split("/", 2)[0];
    }

    /** The first group of the first match; {@code null} without one. */
    static String find(Pattern pattern, String output) {
        Matcher match = pattern.matcher(output);
        return match.find() ? match.group(1) : null;
    }
}
