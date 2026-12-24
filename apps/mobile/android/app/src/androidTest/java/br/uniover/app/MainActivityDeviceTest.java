package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.InputStream;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** The first opening of the app on a device without network. */
public class MainActivityDeviceTest {

    /** Generous: the WebView of an emulator without a graphics card starts slowly. */
    private static final long PAGE_MS = 60_000;
    private static final long NETWORK_MS = 20_000;
    private static final String TITLE = "\"Sem conexão com o UniOver\"";

    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final Context context = instrumentation.getTargetContext();
    private Activity activity;

    @Before
    public void leaveTheNetwork() throws Exception {
        shell("svc wifi disable");
        shell("svc data disable");
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        long end = SystemClock.elapsedRealtime() + NETWORK_MS;
        while (manager.getActiveNetwork() != null && SystemClock.elapsedRealtime() < end) {
            SystemClock.sleep(200);
        }
        assertNull("the device still has a network", manager.getActiveNetwork());
    }

    @After
    public void comeBack() throws Exception {
        if (activity != null) {
            instrumentation.runOnMainSync(activity::finish);
        }
        shell("svc wifi enable");
        shell("svc data enable");
    }

    @Test
    public void opensThePackagedPageWithoutNetwork() {
        Instrumentation.ActivityMonitor monitor = instrumentation.addMonitor(MainActivity.class.getName(), null, false);
        context.startActivity(
            new Intent(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .setClassName(context, MainActivity.class.getName())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        );
        activity = instrumentation.waitForMonitorWithTimeout(monitor, PAGE_MS);
        assertNotNull("the activity did not start", activity);
        String title = null;
        long end = SystemClock.elapsedRealtime() + PAGE_MS;
        while (!TITLE.equals(title) && SystemClock.elapsedRealtime() < end) {
            SystemClock.sleep(250);
            title = ask("document.querySelector('h1') ? document.querySelector('h1').textContent : ''");
        }
        assertEquals(TITLE, title);
        // The style and the scripts of the page come from the app too.
        assertEquals("\"function\"", ask("typeof openSite"));
        assertEquals("true", ask("document.styleSheets.length === 1 && document.styleSheets[0].cssRules.length > 0"));
        assertFalse(activity.isFinishing());
    }

    /** What the page answers, as JSON, or {@code null} while there is no page to answer. */
    private String ask(String script) {
        AtomicReference<String> answer = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            WebView page = ((MainActivity) activity).getBridge().getWebView();
            page.evaluateJavascript(script, answer::set);
        });
        long end = SystemClock.elapsedRealtime() + 2_000;
        while (answer.get() == null && SystemClock.elapsedRealtime() < end) {
            SystemClock.sleep(20);
        }
        return answer.get();
    }

    private void shell(String command) throws Exception {
        UiAutomation automation = instrumentation.getUiAutomation();
        try (InputStream output = new ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command))) {
            while (output.read() >= 0) {
                // Read to the end: the command has finished then.
            }
        }
    }
}
