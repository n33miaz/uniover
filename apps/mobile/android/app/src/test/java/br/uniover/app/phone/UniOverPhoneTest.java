package br.uniover.app.phone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.IntentSender;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Looper;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.WindowManager;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewFeature;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.tv.core.UniOverTvTest;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.io.File;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadow.api.Shadow;
import org.robolectric.shadows.ShadowActivity;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowWebView;
import org.robolectric.util.ReflectionHelpers.ClassParameter;

/** The page side is played by calls made straight to the plugin; the share sheet and the WebView are not real ones. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverPhoneTest.FakeFeature.class,
        UniOverPhoneTest.AndroidPaths.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverPhoneTest {

    private static final String SECRET = "a text only the person knows";

    private static boolean originBound;

    private ActivityController<MainActivity> controller;
    private MainActivity activity;
    private Bridge bridge;
    private UniOverPhone plugin;

    @Before
    public void setUp() throws Exception {
        originBound = true;
        forgetTheFoldersOfTheLastTest();
        // Capacitor reads the WebView version while it starts.
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        activity = controller.get();
        bridge = activity.getBridge();
        assertNotNull(bridge.getPlugin(UniOverPhone.NAME));
        plugin = (UniOverPhone) bridge.getPlugin(UniOverPhone.NAME).getInstance();
    }

    // --- share --------------------------------------------------------------------------------------

    @Test
    public void sharesALinkByTheSheetOfTheSystem() throws Exception {
        FakeCall call = share(new JSObject().put("title", "Title").put("url", "https://example.test/a"));
        ShadowActivity.IntentForResult sheet = openSheet();
        Intent send = sent(sheet);
        assertEquals(Intent.ACTION_SEND, send.getAction());
        assertEquals("text/plain", send.getType());
        assertEquals("https://example.test/a", send.getStringExtra(Intent.EXTRA_TEXT));
        assertEquals("Title", send.getStringExtra(Intent.EXTRA_SUBJECT));

        choose(sheet);
        close(sheet);
        assertEquals("ok", call.outcome);
    }

    @Test
    public void aClosedSheetIsACancelledShare() {
        FakeCall call = share(new JSObject().put("text", "text"));
        close(openSheet());
        assertEquals(PhoneError.CANCELLED, call.outcome);

        // The next one starts from nothing.
        assertEquals("no answer", share(new JSObject().put("text", "text")).outcome);
    }

    @Test
    public void waitsForAChoiceThatIsToldAfterTheSheetCloses() throws Exception {
        FakeCall call = share(new JSObject().put("text", "text"));
        ShadowActivity.IntentForResult sheet = openSheet();
        shadowOf(activity).receiveResult(sheet.intent, Activity.RESULT_CANCELED, null);
        choose(sheet);
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(UniOverPhone.CHOICE_WAIT_MS));
        assertEquals("ok", call.outcome);
    }

    @Test
    public void opensOneSheetAtATime() {
        FakeCall first = share(new JSObject().put("text", "text"));
        assertEquals(PhoneError.BUSY, share(new JSObject().put("text", "text")).outcome);
        assertEquals("no answer", first.outcome);
    }

    @Test
    public void sharesFilesThatOnlyTheChosenAppReads() throws Exception {
        FakeCall call = share(files(file("one.png", "image/png", "YQ=="), file("one.png", "image/jpeg", "YWI=")));
        ShadowActivity.IntentForResult sheet = openSheet();
        Intent send = sent(sheet);
        assertEquals(Intent.ACTION_SEND_MULTIPLE, send.getAction());
        assertEquals("image/*", send.getType());
        assertTrue((send.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0);
        assertEquals(0, send.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        List<Uri> uris = send.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
        assertEquals(2, uris.size());
        assertEquals(2, send.getClipData().getItemCount());
        for (Uri uri : uris) {
            assertEquals("content", uri.getScheme());
            assertEquals(activity.getPackageName() + ".fileprovider", uri.getAuthority());
            assertEquals("one.png", uri.getLastPathSegment());
        }
        File folder = onlyFolder();
        assertEquals("a", read(new File(folder, "0/one.png")));
        assertEquals("ab", read(new File(folder, "1/one.png")));

        // The chosen app may still be reading.
        choose(sheet);
        close(sheet);
        assertEquals("ok", call.outcome);
        assertTrue(folder.exists());

        // Later, the next share clears it.
        assertTrue(folder.setLastModified(0));
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(SharedFiles.KEEP_MS + 60_000));
        share(new JSObject().put("text", "text"));
        assertFalse(folder.exists());
    }

    @Test
    public void aCancelledShareKeepsNoCopy() throws Exception {
        FakeCall call = share(files(file("one.png", "image/png", "YQ==")));
        assertTrue(onlyFolder().exists());
        close(openSheet());
        assertEquals(PhoneError.CANCELLED, call.outcome);
        assertEquals(0, sharedFolder().listFiles().length);
    }

    @Test
    public void refusesFilesOutsideTheRulesOfTheApp() throws Exception {
        for (JSObject file : new JSObject[] {
            file("../one.png", "image/png", "YQ=="),
            file(".one.png", "image/png", "YQ=="),
            file("one.html", "text/html", "YQ==")
        }) {
            assertEquals(PhoneError.INVALID, share(files(file)).outcome);
        }
        // What is not base 64 fails while it is written, and leaves nothing.
        assertEquals(PhoneError.UNAVAILABLE, share(files(file("one.png", "image/png", "Y"))).outcome);
        assertNull(shadowOf(activity).getNextStartedActivityForResult());
        assertEquals(0, sharedFolder().listFiles().length);
    }

    @Test
    public void theSavedStateHasNoSharedContent() {
        share(new JSObject().put("text", SECRET));
        android.os.Bundle state = new android.os.Bundle();
        controller.saveInstanceState(state);
        assertFalse(state.toString().contains(SECRET));
        assertNull(plugin.saveInstanceState());
    }

    // --- screen -------------------------------------------------------------------------------------

    @Test
    public void keepsTheScreenOnUntilThePageReleasesIt() {
        assertFalse(screenStaysOn());
        assertEquals("ok", keepScreenOn(true).outcome);
        assertTrue(screenStaysOn());
        assertEquals("ok", keepScreenOn(false).outcome);
        assertFalse(screenStaysOn());
    }

    @Test
    public void anotherPageStartsWithoutTheScreenLock() {
        keepScreenOn(true);
        bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null);
        assertFalse(screenStaysOn());
    }

    @Test
    public void theScreenLockEndsWhenTheAppLeavesTheScreen() {
        keepScreenOn(true);
        controller.pause().stop();
        assertFalse(screenStaysOn());
        assertEquals(PhoneError.UNAVAILABLE, keepScreenOn(true).outcome);
        controller.start().resume();
        assertFalse(screenStaysOn());
        assertEquals("ok", keepScreenOn(true).outcome);
        controller.pause().stop().destroy();
        assertFalse(screenStaysOn());
    }

    // --- clipboard ----------------------------------------------------------------------------------

    @Test
    public void readsTheClipboardOncePerTap() {
        copy(ClipData.newPlainText(null, "copied"));
        assertEquals(PhoneError.NO_TAP, readText().outcome);
        tap();
        FakeCall call = readText();
        assertEquals("ok", call.outcome);
        assertEquals("copied", call.value.getString("value"));
        assertEquals(PhoneError.NO_TAP, readText().outcome);
    }

    @Test
    public void anOldTapDoesNotReadTheClipboard() {
        copy(ClipData.newPlainText(null, "copied"));
        tap();
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(TapWindow.TAP_MS + 1));
        assertEquals(PhoneError.NO_TAP, readText().outcome);
    }

    @Test
    public void saysWhenTheClipboardHasNoTextOrTooMuch() {
        tap();
        assertEquals("", readText().value.getString("value"));
        copy(ClipData.newRawUri(null, Uri.parse("content://example.test/file")));
        tap();
        assertEquals("", readText().value.getString("value"));
        copy(ClipData.newPlainText(null, "a".repeat(UniOverPhone.MAX_CLIPBOARD + 1)));
        tap();
        assertEquals(PhoneError.TOO_LARGE, readText().outcome);
    }

    // --- all ----------------------------------------------------------------------------------------

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() throws Exception {
        originBound = false;
        tap();
        for (Method method : UniOverPhone.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            FakeCall call = new FakeCall(method.getName(), new JSObject().put("text", "text").put("enabled", true));
            method.invoke(plugin, call);
            assertEquals(method.getName(), PhoneError.ORIGIN, call.outcome);
        }
        assertNull(shadowOf(activity).getNextStartedActivityForResult());
        assertFalse(screenStaysOn());
    }

    @Test
    public void logsNothingOfTheContent() {
        copy(ClipData.newPlainText(null, SECRET));
        ShadowLog.clear();
        tap();
        assertEquals("ok", readText().outcome);
        share(new JSObject().put("text", SECRET));
        close(openSheet());
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            assertFalse(String.valueOf(item.msg).contains(SECRET));
        }
    }

    /** The provider keeps, for the whole process, the folders it read once; each test has its own. */
    private static void forgetTheFoldersOfTheLastTest() throws Exception {
        boolean found = false;
        for (Field field : FileProvider.class.getDeclaredFields()) {
            if (Modifier.isStatic(field.getModifiers()) && Map.class.isAssignableFrom(field.getType())) {
                field.setAccessible(true);
                ((Map<?, ?>) field.get(null)).clear();
                found = true;
            }
        }
        assertTrue("the provider keeps its folders elsewhere", found);
    }

    // --- the page and the person --------------------------------------------------------------------

    private FakeCall share(JSObject data) {
        FakeCall call = new FakeCall("share", data);
        plugin.share(call);
        return call;
    }

    private FakeCall keepScreenOn(boolean enabled) {
        FakeCall call = new FakeCall("keepScreenOn", new JSObject().put("enabled", enabled));
        plugin.keepScreenOn(call);
        return call;
    }

    private FakeCall readText() {
        FakeCall call = new FakeCall("readText", new JSObject());
        plugin.readText(call);
        return call;
    }

    private boolean screenStaysOn() {
        int flags = activity.getWindow().getAttributes().flags;
        return (flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
    }

    private void tap() {
        for (int action : new int[] { MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP }) {
            long now = SystemClock.uptimeMillis();
            MotionEvent event = MotionEvent.obtain(now, now, action, 50, 50, 0);
            // Through the activity, the way Android delivers it.
            activity.dispatchTouchEvent(event);
            event.recycle();
        }
    }

    private void copy(ClipData clip) {
        activity.getSystemService(ClipboardManager.class).setPrimaryClip(clip);
    }

    private ShadowActivity.IntentForResult openSheet() {
        ShadowActivity.IntentForResult sheet = shadowOf(activity).getNextStartedActivityForResult();
        assertNotNull("no share sheet", sheet);
        assertEquals(Intent.ACTION_CHOOSER, sheet.intent.getAction());
        return sheet;
    }

    private static Intent sent(ShadowActivity.IntentForResult sheet) {
        return sheet.intent.getParcelableExtra(Intent.EXTRA_INTENT);
    }

    /** What Android does when the person picks an app. */
    private void choose(ShadowActivity.IntentForResult sheet) throws Exception {
        // The name of this extra depends on the version of Android.
        boolean tells = false;
        for (String name : sheet.intent.getExtras().keySet()) {
            tells |= sheet.intent.getExtras().get(name) instanceof IntentSender;
        }
        assertTrue("the sheet does not tell the choice", tells);
        // Robolectric has no target behind the sender, so this sends the same pending intent by its own name.
        Intent answer = new Intent(activity.getPackageName() + UniOverPhone.SHARE_CHOICE).setPackage(activity.getPackageName());
        int flags = PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_MUTABLE;
        PendingIntent chosen = PendingIntent.getBroadcast(activity, 0, answer, flags);
        assertNotNull("no pending intent for the choice", chosen);
        chosen.send();
        shadowOf(Looper.getMainLooper()).idle();
    }

    /** The sheet always ends as cancelled, chosen or not. */
    private void close(ShadowActivity.IntentForResult sheet) {
        shadowOf(activity).receiveResult(sheet.intent, Activity.RESULT_CANCELED, null);
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(UniOverPhone.CHOICE_WAIT_MS));
    }

    private File sharedFolder() {
        return new File(activity.getCacheDir(), "shared");
    }

    private File onlyFolder() {
        File[] folders = sharedFolder().listFiles();
        assertEquals(1, folders.length);
        return folders[0];
    }

    private static String read(File file) throws Exception {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    private static JSObject file(String name, String type, String base64) {
        return new JSObject().put("name", name).put("mimeType", type).put("base64", base64);
    }

    private static JSObject files(JSObject... files) {
        JSArray list = new JSArray();
        for (JSObject file : files) {
            list.put(file);
        }
        return new JSObject().put("files", list);
    }

    private static class FakeCall extends PluginCall {

        String outcome = "no answer";
        JSObject value;

        FakeCall(String method, JSObject data) {
            super(null, UniOverPhone.NAME, "1", method, data);
        }

        @Override
        public void resolve(JSObject data) {
            value = data;
            outcome = "ok";
        }

        @Override
        public void resolve() {
            outcome = "ok";
        }

        @Override
        public void reject(String message, String code) {
            assertEquals(message, code);
            outcome = code;
        }
    }

    @Implements(WebViewFeature.class)
    public static class FakeFeature {

        @Implementation
        protected static boolean isFeatureSupported(String feature) {
            return WebViewFeature.WEB_MESSAGE_LISTENER.equals(feature) && originBound;
        }
    }

    /** The provider expects the "/" of Android in a path, but files here have the separator of the computer. */
    @Implements(className = AndroidPaths.PROVIDER)
    public static class AndroidPaths {

        static final String PROVIDER = "androidx.core.content.FileProvider$SimplePathStrategy";

        @RealObject
        private Object provider;

        @Implementation
        protected Uri getUriForFile(File file) {
            Uri uri = Shadow.directlyOn(provider, PROVIDER, "getUriForFile", ClassParameter.from(File.class, file));
            return Uri.parse(uri.toString().replace(Uri.encode(File.separator), "/"));
        }

        /** The check is still the one of the provider. */
        @Implementation
        protected boolean belongsToRoot(String file, String root) {
            return Shadow.directlyOn(provider, PROVIDER, "belongsToRoot", path(file), path(root));
        }

        private static ClassParameter<String> path(String path) {
            return ClassParameter.from(String.class, path.replace(File.separatorChar, '/'));
        }
    }
}
