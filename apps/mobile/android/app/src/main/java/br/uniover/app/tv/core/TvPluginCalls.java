package br.uniover.app.tv.core;

import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;

/** Shapes the replies and checks the bridge boundary shared by TV plugins. */
final class TvPluginCalls {

    private TvPluginCalls() {}

    /** The same rule as the other plugins of the app: the bridge answers only when it is bound to the origin of the site. */
    static boolean isOriginBound(Bridge bridge) {
        return (
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            !bridge.getConfig().isUsingLegacyBridge()
        );
    }

    static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }

    static <T> void answer(PluginCall call, CompletableFuture<T> work, Function<T, JSObject> shape) {
        work.whenComplete((value, error) -> {
            if (error == null) {
                call.resolve(shape.apply(value));
            } else {
                reject(call, TvSessions.asTvError(error).code);
            }
        });
    }

    static JSObject shape(FoundTv tv) {
        return new JSObject().put("id", tv.id()).put("family", tv.family()).put("name", tv.name());
    }

    static JSObject shape(PairedTv tv) {
        return new JSObject().put("id", tv.id()).put("family", tv.family()).put("name", tv.name());
    }
}
