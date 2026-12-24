package br.uniover.app.tv.adb;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** The package manager and the home screen of an Android TV, as the double of the agent ({@code support_livre.py}). */
final class FakeAndroid implements FakeAdbd.Machine {

    static final String FACTORY_PACKAGE = "com.google.android.apps.tv.launcherx";
    static final String FACTORY = FACTORY_PACKAGE + "/.home.HomeActivity";
    static final String OURS = "br.uniover.launcher/.HomeActivity";
    private static final String PACKAGE = "br.uniover.launcher";
    private static final String TCL = "com.tcl.tv";
    private static final String NOISE = "Init wrapper sys mutex successful...\r\nopen mma dev failed\r\n";

    final FakeAdbd adbd;
    int sdk = 34;
    boolean leanback = true;
    String home = FACTORY;
    boolean installed;
    int versionCode = 8_000;
    boolean filesDir;
    final Set<String> disabled = new HashSet<>();
    /** Parts of a command that end with a failure. */
    final Set<String> fail = new HashSet<>();
    /** Apps that open and do not stay. */
    final Set<String> dead = new HashSet<>();
    boolean dieAfterDisable;
    boolean needsUser;
    /** The factory screen wins over the chosen one while it is enabled. */
    boolean factoryFirst;
    String installText = "Success\n";
    String maker = "Google";
    boolean tclInstalled = true;
    String foreground;
    Integer level = 2;
    /** Some step left the TV without a home screen. */
    boolean blackScreen;

    FakeAndroid(FakeAdbd adbd) {
        this.adbd = adbd;
        adbd.machine = this;
    }

    private List<String> homes() {
        List<String> homes = new ArrayList<>();
        if (!disabled.contains(FACTORY_PACKAGE)) {
            homes.add(FACTORY);
        }
        if (installed) {
            homes.add(OURS);
        }
        return homes;
    }

    String current() {
        List<String> homes = homes();
        if (factoryFirst && homes.contains(FACTORY)) {
            return FACTORY;
        }
        return homes.contains(home) ? home : homes.contains(FACTORY) ? FACTORY : null;
    }

    private static FakeAdbd.Answer ok(String text) {
        return new FakeAdbd.Answer(true, NOISE + text);
    }

    private static FakeAdbd.Answer no(String text) {
        return new FakeAdbd.Answer(false, NOISE + text);
    }

    @Override
    public synchronized FakeAdbd.Answer shell(String command) {
        String last = command.substring(command.lastIndexOf(' ') + 1);
        if (fail.stream().anyMatch(command::contains)) {
            return no("Error: simulated\n");
        }
        if (command.equals("getprop ro.build.version.sdk")) {
            return ok(sdk + "\n");
        }
        if (command.startsWith("getprop ro.product.")) {
            return ok(maker + "\n");
        }
        if (command.equals("pm list packages --user 0 " + TCL)) {
            return ok(tclInstalled ? "package:" + TCL + "\n" : "");
        }
        if (command.equals("cmd package install-existing " + TCL)) {
            tclInstalled = true;
            return ok("Package " + TCL + " installed for user: 0\n");
        }
        if (command.equals("pm list features")) {
            return ok(leanback ? "feature:android.software.leanback\n" : "feature:android.hardware.wifi\n");
        }
        if (command.equals("pm path " + PACKAGE)) {
            return installed ? ok("package:/data/app/x/base.apk\n") : no("");
        }
        if (command.equals("dumpsys package " + PACKAGE)) {
            return ok(installed ? "    versionCode=" + versionCode + " minSdk=28 targetSdk=36\n    versionName=0.80.0\n" : "");
        }
        if (command.startsWith("pm install -r ")) {
            if (!adbd.files.containsKey(last)) {
                return no("Failure [INSTALL_FAILED_INVALID_URI]\n");
            }
            installed |= installText.contains("Success");
            return installText.contains("Success") ? ok(installText) : no(installText);
        }
        if (command.startsWith("rm -f ")) {
            adbd.files.remove(last);
            return ok("");
        }
        if (command.startsWith("mv -f ")) {
            String[] words = command.split(" ");
            byte[] file = adbd.files.remove(words[2]);
            if (file == null) {
                return no("mv: no such file\n");
            }
            adbd.files.put(words[3], file);
            return ok("");
        }
        if (command.startsWith("cmd package resolve-activity")) {
            return ok(current() == null ? "No activity found\n" : "priority=0 isDefault=true\n" + current() + "\n");
        }
        if (command.contains("query-activities") && command.endsWith("category.HOME")) {
            return ok(String.join("\n", homes()) + "\n");
        }
        if (command.contains("query-activities")) {
            return ok("com.netflix.ninja/.Main\ncom.example.bloat/.Main\n");
        }
        if (command.startsWith("cmd package set-home-activity")) {
            if ((needsUser && !command.contains("--user 0")) || !homes().contains(last)) {
                return no("Error: Failed to set default home\n");
            }
            home = last;
            return ok("Success\n");
        }
        if (command.equals("dumpsys role")) {
            return ok("name=android.app.role.HOME\n        holders=" + home.split("/")[0] + "\n");
        }
        if (command.startsWith("pm disable-user")) {
            disabled.add(last);
            if (dieAfterDisable) {
                dead.add(PACKAGE);
            }
            blackScreen |= homes().isEmpty();
            return ok("Package " + last + " new state: disabled-user\n");
        }
        if (command.startsWith("pm enable")) {
            disabled.remove(last);
            return ok("Package " + last + " new state: enabled\n");
        }
        if (command.equals("pm list packages -s -f")) {
            return ok("package:/system/app/Bloat/Bloat.apk=com.example.bloat\npackage:/data/app/~~x/base.apk=com.netflix.ninja\n");
        }
        if (command.equals("pm list packages -d")) {
            Set<String> lines = new LinkedHashSet<>();
            disabled.forEach(name -> lines.add("package:" + name));
            return ok(String.join("\n", lines) + "\n");
        }
        if (command.startsWith("pidof ")) {
            boolean alive = (!last.equals(PACKAGE) || installed) && !dead.contains(last);
            return alive ? ok("4242\n") : no("");
        }
        if (command.startsWith("ls ")) {
            return filesDir ? ok("") : no("No such file or directory\n");
        }
        if (command.contains("action.QUERY")) {
            return ok("Broadcast completed: result=" + (level == null ? "0" : "1, data=\"level=" + level + "\"") + "\n");
        }
        if (command.contains("action.APPLY_CONFIG")) {
            return ok("Broadcast completed: result=1, data=\"revision=1 avisos=0\"\n");
        }
        if (command.startsWith("dumpsys activity activities")) {
            return ok(foreground == null ? "" : "  mResumedActivity: ActivityRecord{abc u0 " + foreground + "/.Main t7}\n");
        }
        if (command.startsWith("am start -n ")) {
            String component = command.split(" ")[3];
            if (component.startsWith(PACKAGE) && !installed) {
                return no("Error type 3\n");
            }
            filesDir |= component.equals(OURS);
            return ok("Starting: Intent { cmp=" + component + " }\n");
        }
        if (command.equals("pm uninstall " + PACKAGE)) {
            blackScreen |= OURS.equals(current());
            installed = false;
            return ok("Success\n");
        }
        throw new AssertionError("no answer for: " + command);
    }

    /** Only what changes the TV, in order. */
    List<String> changes() {
        List<String> starts = Arrays.asList("pm install", "cmd package set-home", "pm disable", "pm enable", "pm uninstall");
        return adbd.commands.stream().filter(command -> starts.stream().anyMatch(command::startsWith)).toList();
    }
}
