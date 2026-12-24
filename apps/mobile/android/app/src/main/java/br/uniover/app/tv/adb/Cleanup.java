package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.CleanupReport;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.LongSupplier;
import java.util.stream.Collectors;

/**
 * One cleanup of a TV, with the steps, the protected apps and the report of the agent ({@code core/tv/cleanup.py}). It never
 * touches what keeps the remote working, and closes no app unless everything that tells what to protect was read.
 */
final class Cleanup {

    private static final String QUERY = "cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.";
    static final Set<String> PROTECTED = Set.of(
        "com.google.android.tv.remote.service",
        "android",
        "com.android.systemui",
        "com.android.tv.settings",
        "com.android.settings",
        "com.google.android.gms",
        "com.google.android.gsf",
        "com.google.android.tvrecommendations"
    );
    private static final String PROTECTED_START = "com.android.providers.";
    /** Not every name of the remote service is known, so an app with this in its name stays open. */
    private static final String PROTECTED_PART = "remote";

    /** The TV answered that the command did not work: the cleanup goes on. */
    private static final class Refused extends Exception {}

    private interface Step<T> {
        T run() throws TvError, Refused;
    }

    private final AdbShell shell;
    private final TvLimits limits;
    private final LongSupplier clock;
    private final Set<String> failed = new LinkedHashSet<>();
    /** The connection was lost: no other step is tried. */
    private boolean halted;

    Cleanup(AdbShell shell, TvLimits limits, LongSupplier clock) {
        this.shell = shell;
        this.limits = limits;
        this.clock = clock;
    }

    static boolean isProtected(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        return (
            PROTECTED.contains(name) ||
            lower.startsWith(PROTECTED_START) ||
            lower.contains(PROTECTED_PART) ||
            !AppNames.isShown(name)
        );
    }

    /** Fails only when the TV does not answer the first command: nothing was done then. */
    CleanupReport run(boolean closeApps) throws TvError {
        long until = clock.getAsLong() + limits.cleanupBudgetMs;
        Integer before = memory();
        List<String> apps = closable();
        List<String> closed = new ArrayList<>();
        if (closeApps) {
            // The app in front goes to the background first.
            attempt("go-home", () -> act("input keyevent KEYCODE_HOME"));
            settle();
            if (hasTime(until)) {
                attempt("kill-background", () -> act("am kill-all"));
            }
        }
        for (String app : apps) {
            if (!hasTime(until)) {
                break;
            }
            if (!closeApps) {
                trim(app);
            } else if (attempt("force-stop:" + app, () -> act("am force-stop '" + app + "'")) != null) {
                closed.add(app);
            }
        }
        if (closeApps) {
            settle();
        }
        Integer after = attempt("memory-after", this::memory);
        return new CleanupReport(closed, before, after, new ArrayList<>(failed));
    }

    /**
     * The one the phone does by itself: with less than {@code belowMb} free, asks the open apps for memory back, except the one
     * in {@code front}. It closes nothing and does not press HOME. Without a memory after, no app was asked.
     */
    CleanupReport light(int belowMb, String front) throws TvError {
        long until = clock.getAsLong() + limits.cleanupBudgetMs;
        Integer before = memory();
        Integer after = null;
        if (before != null && before < belowMb) {
            if (front == null) {
                failed.add("read-front");
            } else {
                List<String> apps = closable().stream().filter(app -> !app.equals(front)).collect(Collectors.toList());
                for (String app : apps) {
                    if (!hasTime(until)) {
                        break;
                    }
                    trim(app);
                }
                after = apps.isEmpty() ? null : attempt("memory-after", this::memory);
            }
        }
        return new CleanupReport(List.of(), before, after, new ArrayList<>(failed));
    }

    private void trim(String app) {
        attempt("trim-memory:" + app, () -> act("am send-trim-memory '" + app + "' RUNNING_CRITICAL"));
    }

    /** The open apps that may be closed; none when something that has to be protected could not be read. */
    private List<String> closable() {
        Set<String> apps = attempt("list-apps", () -> {
            Set<String> found = AdbText.launchable(shell.run(QUERY + "LEANBACK_LAUNCHER").text()).keySet();
            return found.isEmpty() ? AdbText.launchable(shell.run(QUERY + "LAUNCHER").text()).keySet() : found;
        });
        Set<String> home = attempt("read-protected", () ->
            some(AdbText.launchable(shell.run(QUERY + "HOME").text()).keySet())
        );
        Set<String> keyboard = attempt("read-protected", () ->
            ToolText.componentPackages(read("settings get secure default_input_method"))
        );
        Set<String> access = attempt("read-protected", () ->
            ToolText.componentPackages(read("settings get secure enabled_accessibility_services"))
        );
        Set<String> running = attempt("read-running", () -> some(ToolText.running(read("ps -A"))));
        if (apps == null || home == null || keyboard == null || access == null || running == null) {
            return List.of();
        }
        Set<String> kept = new HashSet<>(home);
        kept.addAll(keyboard);
        kept.addAll(access);
        return apps
            .stream()
            .filter(app -> running.contains(app) && !kept.contains(app) && !isProtected(app))
            .collect(Collectors.toList());
    }

    /** A TV that is on always has a home screen and processes: none is a reading that failed. */
    private static Set<String> some(Set<String> found) throws Refused {
        if (found.isEmpty()) {
            throw new Refused();
        }
        return found;
    }

    private Integer memory() throws TvError {
        return ToolText.memoryMb(shell.run("grep MemAvailable /proc/meminfo").text());
    }

    private String read(String command) throws TvError, Refused {
        AdbShell.Output output = shell.run(command);
        if (!output.succeeded()) {
            throw new Refused();
        }
        return output.text();
    }

    private Boolean act(String command) throws TvError, Refused {
        read(command);
        return true;
    }

    /** {@code null} when the step did not work. */
    private <T> T attempt(String name, Step<T> step) {
        if (halted) {
            return null;
        }
        try {
            return step.run();
        } catch (Refused e) {
            failed.add(name);
        } catch (TvError e) {
            failed.add(name);
            failed.add("adb-lost");
            halted = true;
        }
        return null;
    }

    private boolean hasTime(long until) {
        if (!halted && clock.getAsLong() >= until) {
            failed.add("deadline");
            return false;
        }
        return !halted;
    }

    private void settle() {
        if (!halted) {
            AdbTools.pause(limits.cleanupSettleMs);
        }
    }
}
