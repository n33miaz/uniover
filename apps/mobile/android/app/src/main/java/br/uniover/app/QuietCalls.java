package br.uniover.app;

import android.content.Context;
import com.getcapacitor.Bridge;
import com.getcapacitor.CapConfig;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.MessageHandler;
import java.util.Set;

/**
 * Keeps the arguments of some methods out of the log. With its log on, Capacitor writes the arguments of every call before the
 * plugin has it, and has no choice by method.
 */
final class QuietCalls implements MessageHandler.Interceptor {

    /** The type of a message that calls a plugin. */
    private static final String CALL = "message";
    /** Plugin and method: each one that takes a key, a password, a code or what a person types. */
    static final Set<String> QUIET = Set.of(
        "UniOverClimate.sendWifi",
        "UniOverTv.givePermission",
        "UniOverTv.pairFinish",
        "UniOverTv.text",
        "UniOverVacuum.connect",
        "UniOverVacuum.connectByProject",
        "UniOverVacuum.giveKey"
    );

    private final MessageHandler.Interceptor capacitor;
    private final CapConfig silent;

    private QuietCalls(MessageHandler.Interceptor capacitor, CapConfig silent) {
        this.capacitor = capacitor;
        this.silent = silent;
    }

    static void listen(Bridge bridge, Context context) {
        CapConfig silent = new CapConfig.Builder(context).setLoggingEnabled(false).create();
        bridge.registerInterceptor(CALL, new QuietCalls(bridge.getCallInterceptor(CALL), silent));
    }

    // Capacitor writes the line before this returns; the method itself runs later, in the queue of the plugins.
    @Override
    public void intercept(JSObject message) {
        if (!QUIET.contains(message.getString("pluginId") + "." + message.getString("methodName"))) {
            capacitor.intercept(message);
            return;
        }
        CapConfig before = Logger.config;
        Logger.config = silent;
        try {
            capacitor.intercept(message);
        } finally {
            Logger.config = before;
        }
    }
}
