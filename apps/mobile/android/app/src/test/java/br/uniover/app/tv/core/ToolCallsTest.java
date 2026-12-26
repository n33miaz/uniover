package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class ToolCallsTest {

    private static PluginCall call(Object... pairs) {
        JSObject data = new JSObject();
        for (int i = 0; i < pairs.length; i += 2) {
            data.put((String) pairs[i], pairs[i + 1]);
        }
        return new PluginCall(null, "UniOverTv", "1", "livre", data);
    }

    private static JSObject sleepSettings(int minutes) throws Exception {
        return new JSObject("{\"sleep\":{\"maxMinutes\":" + minutes + "}}");
    }

    private static void refused(Object... pairs) {
        TvError error = assertThrows(TvError.class, () -> ToolCalls.livre(call(pairs)));
        assertEquals(TvError.INVALID, error.code);
    }

    @Test
    public void readsACallWithNothingButTheAction() throws Exception {
        LivreRequest request = ToolCalls.livre(call("action", "status"));
        assertEquals(LivreRequest.Action.STATUS, request.action());
        assertEquals(0, request.revision());
        assertNull(request.photo());
        assertNull(request.minutes());
        assertFalse(request.disableFactory());
        assertTrue(request.uninstall());
        assertFalse(request.install());
    }

    @Test
    public void readsTheChoicesOfTheCall() throws Exception {
        LivreRequest request = ToolCalls.livre(
            call("action", "sleep", "disableFactory", true, "uninstall", false, "install", true, "minutes", 30)
        );
        assertTrue(request.disableFactory());
        assertFalse(request.uninstall());
        assertTrue(request.install());
        assertEquals(Integer.valueOf(30), request.minutes());
    }

    @Test
    public void takesTheMinutesUpToBothLimitsAndNoFurther() throws Exception {
        for (int minutes : new int[] { 0, LivreRequest.SLEEP_MAX_MINUTES }) {
            assertEquals(Integer.valueOf(minutes), ToolCalls.livre(call("action", "sleep", "minutes", minutes)).minutes());
        }
        refused("action", "sleep", "minutes", -1);
        refused("action", "sleep", "minutes", LivreRequest.SLEEP_MAX_MINUTES + 1);
    }

    @Test
    public void refusesACallWithoutAKnownActionOrWithANegativeRevision() {
        refused();
        refused("action", "shell");
        refused("action", "status", "revision", -1);
    }

    @Test
    public void refusesSettingsAndAPhotoThatCannotBeApplied() throws Exception {
        refused("action", "apply");
        refused("action", "apply", "config", new JSObject("{\"command\":\"reboot\"}"));
        refused("action", "apply", "config", sleepSettings(30), "photo", "*");
    }

    @Test
    public void readsTheSettingsAndThePhotoOnlyToApplyThem() throws Exception {
        LivreRequest request = ToolCalls.livre(call("action", "restore", "photo", "*", "config", new JSObject("{\"x\":1}")));
        assertNull(request.photo());
    }

    @Test
    public void writesTheSettingsWithEachRevisionItIsGiven() throws Exception {
        LivreRequest request = ToolCalls.livre(
            call("action", "apply", "config", sleepSettings(30), "revision", 4, "photo", "AQID")
        );
        assertEquals(4, request.revision());
        assertArrayEquals(new byte[] { 1, 2, 3 }, request.photo());
        for (int revision : new int[] { 9, 10, 9 }) {
            JSONObject written = new JSONObject(request.config().apply(revision));
            assertEquals(revision, written.getInt("revision"));
            assertEquals(30, written.getJSONObject("sleep").getInt("maxMinutes"));
        }
    }

    @Test
    public void settingsThatFailWhenWrittenCarryTheCodeOfTheError() throws Exception {
        LivreRequest request = ToolCalls.livre(call("action", "status"));
        IllegalStateException error = assertThrows(IllegalStateException.class, () -> request.config().apply(1));
        assertEquals(TvError.INVALID, error.getMessage());
    }

    @Test
    public void callsAtTheSameTimeDoNotMixTheirSettings() throws Exception {
        ExecutorService threads = Executors.newFixedThreadPool(4);
        try {
            List<Callable<Integer>> calls = new ArrayList<>();
            for (int i = 1; i <= 32; i++) {
                int minutes = i;
                PluginCall one = call("action", "apply", "config", sleepSettings(minutes), "revision", minutes);
                calls.add(() -> {
                    LivreRequest request = ToolCalls.livre(one);
                    JSONObject written = new JSONObject(request.config().apply(request.revision()));
                    assertEquals(minutes, written.getInt("revision"));
                    return written.getJSONObject("sleep").getInt("maxMinutes");
                });
            }
            List<Future<Integer>> answers = threads.invokeAll(calls, 10, TimeUnit.SECONDS);
            for (int i = 0; i < answers.size(); i++) {
                assertEquals(Integer.valueOf(i + 1), answers.get(i).get());
            }
        } finally {
            threads.shutdownNow();
        }
    }

    @Test
    public void shapesACleanupWithWhatItFreed() throws Exception {
        CleanupReport report = new CleanupReport(List.of("com.example.one", "com.example.two"), 256, 640, List.of("go-home"));
        JSObject shaped = ToolCalls.shape(report);
        assertEquals(2, shaped.getInt("closedApps"));
        assertEquals("com.example.two", shaped.getJSONArray("closedPackages").getString(1));
        assertEquals(256, shaped.getInt("memoryBeforeMb"));
        assertEquals(640, shaped.getInt("memoryAfterMb"));
        assertEquals(384, shaped.getInt("freedMb"));
        assertEquals("go-home", shaped.getJSONArray("failedSteps").getString(0));
        assertEquals(shaped.toString(), ToolCalls.shape(report).toString());
    }

    @Test
    public void leavesOutTheMemoryTheTvDidNotTell() throws Exception {
        JSObject shaped = ToolCalls.shape(new CleanupReport(List.of(), null, null, List.of()));
        assertFalse(shaped.has("memoryBeforeMb"));
        assertFalse(shaped.has("memoryAfterMb"));
        assertFalse(shaped.has("freedMb"));
        assertEquals(0, shaped.getInt("closedApps"));
        assertEquals(0, shaped.getJSONArray("closedPackages").length());
    }

    @Test
    public void shapesTheStateOfTvLivre() throws Exception {
        JSObject shaped = ToolCalls.shape(
            new LivreState(
                true,
                30,
                true,
                "1.0",
                "1.1",
                false,
                "com.example.launcher",
                List.of("com.example.off"),
                List.of(new LivreState.App("com.example.app", true, false)),
                2,
                true,
                "synthetic_notice"
            )
        );
        assertTrue(shaped.getBoolean("supported"));
        assertEquals(30, shaped.getInt("sdk"));
        assertTrue(shaped.getBoolean("installed"));
        assertEquals("1.0", shaped.getString("version"));
        assertEquals("1.1", shaped.getString("publishedVersion"));
        assertFalse(shaped.getBoolean("isHome"));
        assertEquals("com.example.launcher", shaped.getString("factoryLauncher"));
        assertEquals("com.example.off", shaped.getJSONArray("disabledPackages").getString(0));
        JSONArray apps = shaped.getJSONArray("apps");
        assertEquals("com.example.app", apps.getJSONObject(0).getString("package"));
        assertTrue(apps.getJSONObject(0).getBoolean("factory"));
        assertFalse(apps.getJSONObject(0).getBoolean("disabled"));
        assertEquals(2, shaped.getInt("launcherLevel"));
        assertTrue(shaped.getBoolean("applyDeferred"));
        assertEquals("synthetic_notice", shaped.getString("notice"));
    }

    @Test
    public void leavesOutWhatTheStateDoesNotHave() {
        JSObject shaped = ToolCalls.shape(
            new LivreState(false, 21, false, null, null, false, null, List.of(), List.of(), null, false, null)
        );
        for (String field : new String[] { "version", "publishedVersion", "factoryLauncher", "launcherLevel", "notice" }) {
            assertFalse(field, shaped.has(field));
        }
    }
}
