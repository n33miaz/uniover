package br.uniover.app.tv.core;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.Base64;
import java.util.Collection;
import org.json.JSONObject;

/** The tasks of {@link TvTools} as the page writes and reads them. */
final class ToolCalls {

    private ToolCalls() {}

    /** The settings are checked here, before anything reaches the TV. */
    static LivreRequest livre(PluginCall call) throws TvError {
        LivreRequest.Action action = LivreRequest.Action.of(call.getString("action"));
        Integer minutes = call.getInt("minutes");
        Integer revision = call.getInt("revision", 0);
        if (
            action == null ||
            revision < 0 ||
            (minutes != null && (minutes < 0 || minutes > LivreRequest.SLEEP_MAX_MINUTES))
        ) {
            throw new TvError(TvError.INVALID);
        }
        boolean applies = action == LivreRequest.Action.APPLY;
        byte[] photo = applies ? photo(call.getString("photo")) : null;
        JSONObject settings = applies ? call.getObject("config") : null;
        if (applies) {
            LivreConfig.write(settings, revision, photo != null);
        }
        return new LivreRequest(
            action,
            now -> {
                try {
                    return LivreConfig.write(settings, now, photo != null);
                } catch (TvError e) {
                    throw new IllegalStateException(e.code);
                }
            },
            revision,
            photo,
            is(call, "disableFactory", false),
            is(call, "uninstall", true),
            is(call, "install", false),
            minutes
        );
    }

    private static boolean is(PluginCall call, String name, boolean normally) {
        return Boolean.TRUE.equals(call.getBoolean(name, normally));
    }

    private static byte[] photo(String base64) throws TvError {
        try {
            return base64 == null ? null : Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException e) {
            throw new TvError(TvError.INVALID);
        }
    }

    static JSObject shape(CleanupReport report) {
        return new JSObject()
            .put("closedApps", report.closedPackages().size())
            .put("closedPackages", array(report.closedPackages()))
            .put("memoryBeforeMb", report.memoryBeforeMb())
            .put("memoryAfterMb", report.memoryAfterMb())
            .put("freedMb", report.freedMb())
            .put("failedSteps", array(report.failedSteps()));
    }

    static JSObject shape(LivreState state) {
        JSArray apps = new JSArray();
        for (LivreState.App app : state.apps()) {
            apps.put(new JSObject().put("package", app.name()).put("factory", app.factory()).put("disabled", app.disabled()));
        }
        return new JSObject()
            .put("supported", state.supported())
            .put("sdk", state.sdk())
            .put("installed", state.installed())
            .put("version", state.version())
            .put("publishedVersion", state.publishedVersion())
            .put("isHome", state.isHome())
            .put("factoryLauncher", state.factoryLauncher())
            .put("disabledPackages", array(state.disabledPackages()))
            .put("apps", apps)
            .put("launcherLevel", state.launcherLevel())
            .put("applyDeferred", state.applyDeferred())
            .put("notice", state.notice());
    }

    private static JSArray array(Collection<String> values) {
        JSArray array = new JSArray();
        values.forEach(array::put);
        return array;
    }
}
