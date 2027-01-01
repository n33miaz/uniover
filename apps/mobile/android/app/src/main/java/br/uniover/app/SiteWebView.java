package br.uniover.app;

import android.content.Context;
import android.util.AttributeSet;
import android.webkit.WebView;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.CapacitorWebView;

/**
 * The WebView of the site, which knows by which way the page reaches the plugins. Capacitor ties its bridge to the origin of the
 * site with a listener and, when it cannot, gives the page a plain JavaScript interface, which any frame of any origin can call.
 * It tells nobody which of the two it used, so the WebView sees it. The layout of Capacitor is replaced to have this class.
 */
public class SiteWebView extends CapacitorWebView {

    /** As {@code MessageHandler} of Capacitor names it, in both ways. */
    private static final String BRIDGE = "androidBridge";

    /** Written on the main thread, read by the plugins. */
    private volatile boolean openToAnyOrigin;

    public SiteWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public void addJavascriptInterface(Object object, String name) {
        if (BRIDGE.equals(name)) {
            openToAnyOrigin = true;
        }
        super.addJavascriptInterface(object, name);
    }

    /** The one rule of every plugin of the app: it answers only when the bridge in use is bound to the origin of the site. */
    public static boolean isOriginBound(Bridge bridge) {
        WebView page = bridge.getWebView();
        return (
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            !bridge.getConfig().isUsingLegacyBridge() &&
            page instanceof SiteWebView site &&
            !site.openToAnyOrigin
        );
    }
}
