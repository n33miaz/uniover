package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.ConnectivityManager;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** The first opening of the app on a device without network, the back button of the system and the end of the renderer. */
public class MainActivityDeviceTest {

    /** Generous: the WebView of an emulator without a graphics card starts slowly. */
    private static final long PAGE_MS = 60_000;
    private static final String TITLE = "\"Sem conexão com o UniOver\"";
    /** Stands for the site: a tap opens the TV area from the start page, and a sheet from the TV area. */
    private static final String SITE_PAGE = """
        <!doctype html>
        <style>html, body, button { width: 100%; height: 100%; margin: 0; }</style>
        <button>Tap</button>
        <dialog>Sheet</dialog>
        <script>
          var sheet = document.querySelector('dialog');
          document.querySelector('button').onclick = function () {
            if (location.pathname === '/') history.pushState(null, '', '/tv/');
            else sheet.showModal();
          };
          window.uniOverCloseDialog = function () {
            if (!sheet.open) return false;
            sheet.close();
            return true;
          };
        </script>
        """;
    private static final String WHERE = "location.pathname + (sheet.open ? ' sheet' : '')";

    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final Context context = instrumentation.getTargetContext();
    private Activity activity;

    @Before
    public void theDeviceHasNoNetwork() {
        assertNull("run.sh takes the network away", context.getSystemService(ConnectivityManager.class).getActiveNetwork());
    }

    @After
    public void leave() {
        if (activity != null) {
            instrumentation.runOnMainSync(activity::finish);
        }
    }

    @Test
    public void opensThePackagedPageWithoutNetwork() {
        openThePackagedPage();
        // The style and the scripts of the page come from the app too.
        assertEquals("\"function\"", ask("typeof openSite"));
        assertEquals("true", ask("document.styleSheets.length === 1 && document.styleSheets[0].cssRules.length > 0"));
        assertFalse(activity.isFinishing());
    }

    @Test
    public void backLeavesFromThePackagedPage() {
        openThePackagedPage();
        back();
        assertLeft();
    }

    @Test
    public void backClosesTheSheetThenOpensThePageBeforeThenLeaves() {
        openThePackagedPage();
        openTheSite("/");
        assertShows("/");
        tap();
        assertShows("/tv/");
        tap();
        assertShows("/tv/ sheet");
        back();
        assertShows("/tv/");
        back();
        assertShows("/");
        back();
        assertLeft();
    }

    @Test
    public void survivesTheEndOfTheRendererAndReopensTheWorkout() {
        openThePackagedPage();
        openTheSite("/treino/sessao");
        assertShows("/treino/sessao");
        assertAnswers("\"kept\"", "localStorage.setItem('workout', 'kept'), localStorage.getItem('workout')");
        Instrumentation.ActivityMonitor monitor = instrumentation.addMonitor(MainActivity.class.getName(), null, false);
        instrumentation.runOnMainSync(() -> page().loadUrl("chrome://crash"));
        activity = instrumentation.waitForMonitorWithTimeout(monitor, PAGE_MS);
        assertNotNull("the activity was not rebuilt", activity);
        // Without network the page that opens again fails, and the packaged page tells which one it was.
        assertAnswers("\"/treino/sessao\"", "window.SITE_PAGE ? new URL(window.SITE_PAGE).pathname : ''");
        openTheSite("/treino/sessao");
        assertShows("/treino/sessao");
        assertAnswers("\"kept\"", "localStorage.getItem('workout')");
    }

    private void openTheSite(String path) {
        instrumentation.runOnMainSync(() -> {
            WebView page = page();
            String site = ((MainActivity) activity).getBridge().getServerUrl();
            page.setWebViewClient(new SiteClient(site, page.getWebViewClient()));
            page.loadUrl(site + path);
        });
    }

    private void openThePackagedPage() {
        Instrumentation.ActivityMonitor monitor = instrumentation.addMonitor(MainActivity.class.getName(), null, false);
        context.startActivity(
            new Intent(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .setClassName(context, MainActivity.class.getName())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        );
        activity = instrumentation.waitForMonitorWithTimeout(monitor, PAGE_MS);
        assertNotNull("the activity did not start", activity);
        // The heading is there before the script of the page has run.
        assertAnswers(
            TITLE,
            "document.readyState === 'complete' && document.querySelector('h1') ? document.querySelector('h1').textContent : ''"
        );
        assertTrue("the app is not in front", waitUntil(activity::hasWindowFocus));
    }

    private void tap() {
        int[] corner = new int[2];
        int[] size = new int[2];
        instrumentation.runOnMainSync(() -> {
            page().getLocationOnScreen(corner);
            size[0] = page().getWidth();
            size[1] = page().getHeight();
        });
        float x = corner[0] + size[0] / 2f;
        float y = corner[1] + size[1] / 2f;
        long now = SystemClock.uptimeMillis();
        instrumentation.sendPointerSync(MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, x, y, 0));
        instrumentation.sendPointerSync(MotionEvent.obtain(now, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y, 0));
    }

    private void back() {
        instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);
    }

    private void assertShows(String where) {
        assertAnswers('"' + where + '"', WHERE);
        assertTrue("the app left", activity.hasWindowFocus());
    }

    /** Android ends the activity, or from Android 12 on only hides it. */
    private void assertLeft() {
        assertTrue("the app did not leave", waitUntil(() -> !activity.hasWindowFocus()));
    }

    private void assertAnswers(String expected, String script) {
        AtomicReference<String> last = new AtomicReference<>();
        waitUntil(() -> {
            last.set(ask(script));
            return expected.equals(last.get());
        });
        assertEquals(expected, last.get());
    }

    private static boolean waitUntil(BooleanSupplier done) {
        long end = SystemClock.elapsedRealtime() + PAGE_MS;
        while (!done.getAsBoolean()) {
            if (SystemClock.elapsedRealtime() > end) {
                return false;
            }
            SystemClock.sleep(100);
        }
        return true;
    }

    private WebView page() {
        return ((MainActivity) activity).getBridge().getWebView();
    }

    /** What the page answers, as JSON, or {@code null} while there is no page to answer. */
    private String ask(String script) {
        AtomicReference<String> answer = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            page().evaluateJavascript(script, answer::set);
        });
        long end = SystemClock.elapsedRealtime() + 2_000;
        while (answer.get() == null && SystemClock.elapsedRealtime() < end) {
            SystemClock.sleep(20);
        }
        return answer.get();
    }

    /** Answers the pages of the site without network; the client of the app does all the rest. */
    private static final class SiteClient extends WebViewClient {

        private final String site;
        private final WebViewClient app;

        SiteClient(String site, WebViewClient app) {
            this.site = site;
            this.app = app;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (request.isForMainFrame() && request.getUrl().toString().startsWith(site + "/")) {
                byte[] html = SITE_PAGE.getBytes(StandardCharsets.UTF_8);
                return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(html));
            }
            return app.shouldInterceptRequest(view, request);
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            app.onPageStarted(view, url, favicon);
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            app.doUpdateVisitedHistory(view, url, isReload);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            app.onReceivedError(view, request, error);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            return app.onRenderProcessGone(view, detail);
        }
    }
}
