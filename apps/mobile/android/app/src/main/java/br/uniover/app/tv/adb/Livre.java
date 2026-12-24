package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.LivreRequest;
import br.uniover.app.tv.core.LivreState;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * One request of TV Livre, with the steps of the agent ({@code core/tv/livre.py}). Their order is what keeps the TV with a
 * home screen: the previous one is on record before anything changes, ours counts only after it was seen working, the factory
 * one is disabled only after that, and a step that fails puts the previous one back. Every command is fixed text; the only
 * variable parts are package names, components the TV gave and numbers.
 */
final class Livre {

    static final String PACKAGE = "br.uniover.launcher";
    private static final String HOME = PACKAGE + "/.HomeActivity";
    private static final String SLEEP = PACKAGE + "/.SleepActivity";
    private static final String FILES = "/sdcard/Android/data/" + PACKAGE + "/files";
    /** The one place where files arrive on the TV. It is empty again at the end. */
    private static final String TEMP = "/data/local/tmp/uniover-tools.apk";
    private static final String TCL_TV = "com.tcl.tv";
    private static final int SDK_MIN = 28;
    private static final int APPS_MAX = 300;
    /** Of an app that does not know the question. */
    private static final int OLD_LEVEL = 1;

    private static final String MAIN_HOME = "-a android.intent.action.MAIN -c android.intent.category.HOME";
    private static final String QUERY_HOMES = "cmd package query-activities --brief " + MAIN_HOME;
    private static final String QUERY_APPS =
        "cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.";
    private static final String OPEN = "am start -n " + HOME;
    private static final String BROADCAST = "am broadcast -n " + PACKAGE + "/.ConfigReceiver -a " + PACKAGE + ".action.";

    private static final Pattern SDK = Pattern.compile("(?m)^(\\d{1,3})$");
    private static final Pattern VERSION_NAME = Pattern.compile("versionName=(\\S{1,40})");
    private static final Pattern VERSION_CODE = Pattern.compile("versionCode=(\\d{1,18})\\b");
    private static final Pattern LEVEL = Pattern.compile("result=\\d+, data=\"level=(\\d{1,2})\"");
    private static final Pattern HOME_ROLE = Pattern.compile("name=android\\.app\\.role\\.HOME\\s+holders=([A-Za-z][A-Za-z0-9_.]+)");
    private static final Pattern IN_FRONT = Pattern.compile("ResumedActivity[:=]\\s*ActivityRecord\\{\\S+ u\\d+ ([A-Za-z][A-Za-z0-9_.]*)/");
    private static final Pattern PROCESS = Pattern.compile("(?m)^(\\d+)(?: \\d+)*$");

    private interface Steps {
        void run() throws TvError;
    }

    private final AdbShell shell;
    private final LivreRecords records;
    private final String serial;
    private final ReleaseApk apk;
    private final Predicate<byte[]> isPhoto;
    private final TvLimits limits;
    private boolean deferred;
    private String notice;

    Livre(AdbShell shell, LivreRecords records, String serial, ReleaseApk apk, Predicate<byte[]> isPhoto, TvLimits limits) {
        this.shell = shell;
        this.records = records;
        this.serial = serial;
        this.apk = apk;
        this.isPhoto = isPhoto;
        this.limits = limits;
    }

    /** The settings arrived and the TV shows them the next time it goes home: another app was in front. */
    boolean deferred() {
        return deferred;
    }

    /** A code of {@link LivreCodes}, or {@code null}. */
    String notice() {
        return notice;
    }

    void run(LivreRequest request) throws TvError {
        if (request.action() == LivreRequest.Action.STATUS) {
            return;
        }
        if (!isSupported(sdk())) {
            throw new TvError(LivreCodes.UNSUPPORTED);
        }
        switch (request.action()) {
            case INSTALL -> install();
            case SET_HOME -> setHome(request.disableFactory());
            case RESTORE -> restore(request.uninstall());
            case APPLY -> apply(request);
            case SLEEP -> sleep(request);
            default -> throw new TvError(TvError.INVALID);
        }
    }

    private AdbShell.Output ask(String command) throws TvError {
        return shell.run(command, limits.toolCommandMs);
    }

    // --- what the TV is and has -----------------------------------------------------------------

    LivreState read() throws TvError {
        int sdk = sdk();
        if (!isSupported(sdk)) {
            return new LivreState(false, sdk, false, null, null, false, null, List.of(), List.of(), null, false, null);
        }
        boolean installed = isInstalled();
        String version = installed ? ToolText.find(VERSION_NAME, ask("dumpsys package " + PACKAGE).text()) : null;
        Integer level = installed ? level() : null;
        boolean isHome = PACKAGE.equals(homePackage());
        if (!isHome) {
            repair();
        }
        LivreRecord record = records.get(serial);
        return new LivreState(
            true, sdk, installed, version, null, isHome, record.factory, record.disabled, apps(record.disabled), level, false, null
        );
    }

    /** A change that was interrupted between its steps left the TV without ours and with the factory one put aside. */
    private void repair() throws TvError {
        LivreRecord record = records.get(serial);
        if (record.factory == null) {
            return;
        }
        String factory = ToolText.packageOf(record.factory);
        boolean disabled = record.disabled.contains(factory);
        if (disabled || PACKAGE.equals(homeRole())) {
            openPrevious(record.factory, disabled);
            forgetDisabledIfBack(record, factory);
        }
    }

    private int sdk() throws TvError {
        String sdk = ToolText.find(SDK, String.join("\n", ToolText.lines(ask("getprop ro.build.version.sdk").text())));
        if (sdk == null) {
            // The TV is still starting.
            throw new TvError(TvError.ADB_UNREACHABLE);
        }
        return Integer.parseInt(sdk);
    }

    private boolean isSupported(int sdk) throws TvError {
        if (sdk < SDK_MIN) {
            return false;
        }
        AdbShell.Output features = ask("pm list features");
        if (!features.ok() || ToolText.lines(features.text()).isEmpty()) {
            throw new TvError(TvError.ADB_UNREACHABLE);
        }
        return features.text().contains("android.software.leanback");
    }

    private boolean isInstalled() throws TvError {
        return ask("pm path " + PACKAGE).text().contains("package:");
    }

    private void requireInstalled() throws TvError {
        if (!isInstalled()) {
            throw new TvError(LivreCodes.NOT_INSTALLED);
        }
    }

    /** What the installed app can do; {@code null} when the TV did not say. */
    private Integer level() throws TvError {
        AdbShell.Output answer = ask(BROADCAST + "QUERY");
        String level = ToolText.find(LEVEL, answer.text());
        return !answer.ok() ? null : Integer.valueOf(level == null ? OLD_LEVEL : Integer.parseInt(level));
    }

    private List<LivreState.App> apps(List<String> disabledHere) throws TvError {
        Set<String> names = AdbText.launchable(ask(QUERY_APPS + "LEANBACK_LAUNCHER").text()).keySet();
        if (names.isEmpty()) {
            names = AdbText.launchable(ask(QUERY_APPS + "LAUNCHER").text()).keySet();
        }
        Set<String> factory = new HashSet<>();
        for (String line : AdbText.packages(ask("pm list packages -s -f").text())) {
            // An app of the system that was updated lives in /data, as the ones the person installed.
            if (!line.startsWith("/data/")) {
                factory.add(line.substring(line.lastIndexOf('=') + 1));
            }
        }
        List<String> disabled = AdbText.packages(ask("pm list packages -d").text());
        Set<String> all = new LinkedHashSet<>(names);
        all.addAll(disabledHere);
        all.remove(PACKAGE);
        return all
            .stream()
            .limit(APPS_MAX)
            .map(name -> new LivreState.App(name, factory.contains(name), disabled.contains(name)))
            .collect(Collectors.toList());
    }

    // --- the home screen ------------------------------------------------------------------------

    /** The component that opens with the home button; {@code null} when the TV did not say. */
    private String home() throws TvError {
        List<String> found = ToolText.components(ask("cmd package resolve-activity --brief " + MAIN_HOME).text());
        return found.isEmpty() ? null : found.get(found.size() - 1);
    }

    private String homePackage() throws TvError {
        return ToolText.packageOf(home());
    }

    /** Who Android has as the home app, which some TVs do not follow. */
    private String homeRole() throws TvError {
        AdbShell.Output roles = ask("dumpsys role");
        return roles.ok() ? ToolText.find(HOME_ROLE, roles.text()) : null;
    }

    private List<String> otherHomes() throws TvError {
        List<String> homes = ToolText.components(ask(QUERY_HOMES).text());
        homes.removeIf(home -> PACKAGE.equals(ToolText.packageOf(home)));
        return homes;
    }

    private boolean chooseHome(String component) throws TvError {
        // Some systems want the user said.
        for (String user : new String[] { "", "--user 0 " }) {
            if (ask("cmd package set-home-activity " + user + component).text().contains("Success")) {
                return true;
            }
        }
        return false;
    }

    /** Opens it and looks again a little later: an app may install, open and fall. */
    private boolean runs(String command, String name) throws TvError {
        AdbShell.Output started = ask(command);
        if (!started.succeeded()) {
            return false;
        }
        AdbTools.pause(limits.launcherStartMs);
        return ToolText.find(PROCESS, String.join("\n", ToolText.lines(ask("pidof " + name).text()))) != null;
    }

    private void requireOursRuns(String code) throws TvError {
        if (!runs(OPEN, PACKAGE)) {
            throw new TvError(code);
        }
    }

    /** The home screen of now, on disk before anything changes. */
    private LivreRecord recordPrevious() throws TvError {
        LivreRecord record = records.get(serial);
        if (record.factory == null) {
            String now = home();
            List<String> others = otherHomes();
            if (now == null || !others.contains(now)) {
                throw new TvError(LivreCodes.NO_FACTORY_LAUNCHER);
            }
            record.factory = now;
            record.candidates = others;
            records.put(serial, record);
        }
        return record;
    }

    private void openPrevious(String component, boolean enable) throws TvError {
        String name = ToolText.packageOf(component);
        if (enable) {
            ask("pm enable --user 0 " + name);
        }
        chooseHome(component);
        runs("am start -n " + component, name);
    }

    private void forgetDisabledIfBack(LivreRecord record, String factory) throws TvError {
        if (factory.equals(homePackage()) && factory.equals(homeRole())) {
            record.disabled.remove(factory);
            records.put(serial, record);
        }
    }

    /** Steps that change the TV, with what undoes them. The reason that is told is the one of the step that failed. */
    private static void orElse(Steps steps, Steps undo) throws TvError {
        try {
            steps.run();
        } catch (TvError failure) {
            try {
                undo.run();
            } catch (TvError e) {
                // The record is on disk: the next reading of the state tries again.
            }
            throw failure;
        }
    }

    // --- install --------------------------------------------------------------------------------

    private void install() throws TvError {
        String previous = home();
        boolean wasHome = PACKAGE.equals(ToolText.packageOf(previous));
        if (!wasHome && !isInstalled()) {
            recordPrevious();
        }
        keepTclApp();
        LauncherApk file = apk.fetch();
        String installed = ToolText.find(VERSION_CODE, ask("dumpsys package " + PACKAGE).text());
        if (installed != null && file.versionCode() < Long.parseLong(installed)) {
            throw new TvError(LivreCodes.APK_OLDER);
        }
        withFile(file.content(), () ->
            orElse(
                () -> {
                    AdbShell.Output result = shell.run("pm install -r " + TEMP, limits.pushMs);
                    if (result.text().contains("INSTALL_FAILED_UPDATE_INCOMPATIBLE")) {
                        throw new TvError(LivreCodes.SIGNATURE_MISMATCH);
                    }
                    if (!result.ok() || !result.text().contains("Success")) {
                        throw new TvError(LivreCodes.INSTALL_FAILED);
                    }
                    // The first run makes the folder of the settings.
                    requireOursRuns(LivreCodes.LAUNCHER_NOT_RUNNING);
                },
                () -> {
                    if (previous != null) {
                        openPrevious(previous, false);
                    }
                }
            )
        );
        if (wasHome && !PACKAGE.equals(homePackage())) {
            chooseHome(HOME);
        }
    }

    /** Puts a file on the TV for the time of {@code steps}. */
    private void withFile(byte[] content, Steps steps) throws TvError {
        try {
            if (!shell.push(content, TEMP)) {
                throw new TvError(LivreCodes.PUSH_FAILED);
            }
            steps.run();
        } finally {
            try {
                ask("rm -f " + TEMP);
            } catch (TvError e) {
                // The next file takes the same place.
            }
        }
    }

    /** On a TCL the power key goes through its live TV app. Without it the TV does not turn off, so it is put back. */
    private void keepTclApp() {
        try {
            boolean tcl = false;
            for (String property : new String[] { "manufacturer", "brand" }) {
                List<String> maker = ToolText.lines(ask("getprop ro.product." + property).text());
                tcl |= maker.stream().anyMatch(line -> line.toLowerCase(Locale.ROOT).contains("tcl"));
            }
            if (!tcl || AdbText.packages(ask("pm list packages --user 0 " + TCL_TV).text()).contains(TCL_TV)) {
                return;
            }
            AdbShell.Output restored = ask("cmd package install-existing " + TCL_TV);
            boolean back = restored.ok() && restored.text().contains("installed for user");
            notice = back ? LivreCodes.NOTICE_TCL_RESTORED : LivreCodes.NOTICE_TCL_MISSING;
        } catch (TvError e) {
            notice = LivreCodes.NOTICE_TCL_MISSING;
        }
    }

    // --- set and restore ------------------------------------------------------------------------

    private void setHome(boolean disableFactory) throws TvError {
        requireInstalled();
        LivreRecord record = recordPrevious();
        String factory = ToolText.packageOf(record.factory);
        requireOursRuns(LivreCodes.LAUNCHER_NOT_RUNNING);
        orElse(
            () -> {
                if (!chooseHome(HOME)) {
                    throw new TvError(LivreCodes.SET_HOME_FAILED);
                }
                boolean first = PACKAGE.equals(homePackage());
                boolean chosen = PACKAGE.equals(homeRole());
                if (!first && !chosen) {
                    throw new TvError(LivreCodes.VERIFY_FAILED);
                }
                if (!first && !disableFactory) {
                    throw new TvError(LivreCodes.FACTORY_PRIORITY);
                }
                requireOursRuns(LivreCodes.LAUNCHER_NOT_RUNNING);
                if (disableFactory) {
                    if (!chosen) {
                        throw new TvError(LivreCodes.VERIFY_FAILED);
                    }
                    disableFactory(record, factory);
                }
            },
            () -> {
                openPrevious(record.factory, disableFactory);
                forgetDisabledIfBack(record, factory);
            }
        );
    }

    private void disableFactory(LivreRecord record, String factory) throws TvError {
        if (!record.disabled.contains(factory)) {
            record.disabled.add(factory);
            records.put(serial, record);
        }
        AdbShell.Output result = ask("pm disable-user --user 0 " + factory);
        if (!result.ok() || !result.text().contains("disabled")) {
            throw new TvError(LivreCodes.DISABLE_FAILED);
        }
        if (!PACKAGE.equals(homePackage())) {
            throw new TvError(LivreCodes.VERIFY_FAILED);
        }
        requireOursRuns(LivreCodes.VERIFY_FAILED);
    }

    private void restore(boolean uninstall) throws TvError {
        LivreRecord record = records.get(serial);
        String previous = home();
        Set<String> candidates = new LinkedHashSet<>();
        if (record.factory != null) {
            candidates.add(record.factory);
        }
        candidates.addAll(record.candidates.isEmpty() && record.factory == null ? otherHomes() : record.candidates);
        boolean back = false;
        for (String component : candidates) {
            back = back || comesBack(component);
        }
        if (!back) {
            if (previous != null) {
                openPrevious(previous, false);
            }
            throw new TvError(LivreCodes.VERIFY_FAILED);
        }
        List<String> left = new ArrayList<>();
        for (String name : record.disabled) {
            if (!ask("pm enable --user 0 " + name).ok()) {
                left.add(name);
            }
        }
        record.disabled = left;
        records.put(serial, record);
        if (uninstall) {
            String result = ask("pm uninstall " + PACKAGE).text();
            if (!result.contains("Success") && !result.contains("Unknown package")) {
                throw new TvError(LivreCodes.UNINSTALL_FAILED);
            }
        }
        if (left.isEmpty()) {
            LivreRecord rest = new LivreRecord();
            // The settings stay on the TV with the app.
            rest.revision = uninstall ? 0 : record.revision;
            records.put(serial, rest);
        }
    }

    private boolean comesBack(String component) throws TvError {
        String name = ToolText.packageOf(component);
        ask("pm enable --user 0 " + name);
        return chooseHome(component) && Objects.equals(name, homePackage()) && runs("am start -n " + component, name);
    }

    // --- settings, photo and sleep --------------------------------------------------------------

    private void apply(LivreRequest request) throws TvError {
        byte[] photo = request.photo();
        if (photo != null && (photo.length > limits.photoMaxBytes || !isPhoto.test(photo))) {
            throw new TvError(LivreCodes.INVALID_PHOTO);
        }
        requireInstalled();
        LivreRecord record = records.get(serial);
        record.revision = Math.max(record.revision, request.revision()) + 1;
        records.put(serial, record);
        byte[] settings = request.config().apply(record.revision).getBytes(StandardCharsets.UTF_8);
        if (hasFolder()) {
            if (photo != null) {
                put("wallpaper.jpg", photo);
            }
            put("config.json", settings);
        } else if (photo != null) {
            throw new TvError(LivreCodes.NO_FILES_DIR);
        } else {
            String message = Base64.getEncoder().encodeToString(settings);
            if (!ask(BROADCAST + "APPLY_CONFIG --es config_b64 '" + message + "'").text().contains("result=1")) {
                throw new TvError(LivreCodes.PUSH_FAILED);
            }
        }
        deferred = isWatching(record);
        if (!deferred) {
            requireOursRuns(LivreCodes.LAUNCHER_NOT_RUNNING);
        }
    }

    private boolean hasFolder() throws TvError {
        if (ask("ls " + FILES).ok()) {
            return true;
        }
        ask(OPEN);
        return ask("ls " + FILES).ok();
    }

    /** The app never reads half a file: it gets its name only after it is whole in the folder. */
    private void put(String name, byte[] content) throws TvError {
        String path = FILES + "/" + name;
        withFile(content, () -> {
            if (!ask("mv -f " + TEMP + " " + path + ".tmp").ok() || !ask("mv -f " + path + ".tmp " + path).ok()) {
                throw new TvError(LivreCodes.PUSH_FAILED);
            }
        });
    }

    /** An app that is not a home screen is in front. Without an answer, no. */
    private boolean isWatching(LivreRecord record) throws TvError {
        AdbShell.Output activities = ask("dumpsys activity activities | grep -E \"ResumedActivity\"");
        String front = activities.ok() ? ToolText.find(IN_FRONT, activities.text()) : null;
        if (front == null || front.equals(PACKAGE) || front.equals(homePackage())) {
            return false;
        }
        return !front.equals(ToolText.packageOf(record.factory)) &&
            record.candidates.stream().noneMatch(home -> front.equals(ToolText.packageOf(home)));
    }

    private void sleep(LivreRequest request) throws TvError {
        if (!isInstalled()) {
            if (!request.install()) {
                throw new TvError(LivreCodes.NOT_INSTALLED);
            }
            install();
        }
        String minutes = request.minutes() == null ? "" : " --ei " + PACKAGE + ".extra.MAX_MINUTES " + request.minutes();
        if (!ask("am start -n " + SLEEP + minutes).succeeded()) {
            throw new TvError(LivreCodes.SLEEP_FAILED);
        }
    }
}
