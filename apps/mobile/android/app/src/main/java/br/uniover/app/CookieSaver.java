package br.uniover.app;

import android.util.Log;
import android.webkit.CookieManager;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/**
 * The sign-in is a cookie of the WebView, which writes it to disk some time later: a process that ends before that loses
 * it. Capacitor writes only the cookies set through its own plugins, not the ones the site receives.
 */
final class CookieSaver {

    /** One thread: the write waits for the disk, which the main thread must not do. */
    private static final Executor WRITER = Executors.newSingleThreadExecutor();

    private CookieSaver() {}

    static void save() {
        WRITER.execute(() -> {
            try {
                CookieManager.getInstance().flush();
            } catch (RuntimeException e) {
                // A WebView being updated has no cookie store for a moment. The next call writes.
                Log.w("CookieSaver", "The cookies were not written", e);
            }
        });
    }
}
