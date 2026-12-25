package br.uniover.app.tv.core;

import android.app.Activity;
import android.content.Context;
import android.os.SystemClock;
import br.uniover.app.R;
import br.uniover.app.tv.adb.AdbTvs;
import br.uniover.app.tv.androidtv.AndroidTvFamily;
import br.uniover.app.tv.roku.RokuFamily;
import br.uniover.app.tv.samsung.SamsungFamily;
import java.io.File;
import java.util.List;
import java.util.function.Supplier;

/**
 * The paired TVs, the families that talk to them and the network of the phone, one of each per process. The page, the
 * timers and the wake packet of a PC share them: two lists over one file would undo each other, and a family remembers the
 * last press of a button that is a toggle.
 */
final class TvStack {

    private static TvStack shared;

    final Vault vault = new KeystoreVault();
    final AndroidNetwork network;
    final AddressRules.Check rule;
    final PairedTvs tvs;
    final AdbTvs adb;
    final TvFamilies families;
    private final Context context;
    /** Where a family may explain something; nothing without the page. */
    private volatile Supplier<? extends Activity> screen = () -> null;

    static synchronized TvStack of(Context context) {
        Context app = context.getApplicationContext();
        if (shared == null || shared.context != app) {
            shared = new TvStack(app, new TvLimits());
        }
        return shared;
    }

    private TvStack(Context context, TvLimits limits) {
        this.context = context;
        File folder = context.getNoBackupFilesDir();
        network = new AndroidNetwork(context);
        rule = address -> AddressRules.allows(address, network.current());
        Dialer dialer = new Dialer(network, rule);
        tvs = new PairedTvs(new File(folder, "tvs"), vault);
        adb = AdbTvs.create(dialer, tvs, limits, SystemClock::elapsedRealtime);
        families = new TvFamilies(
            List.of(
                AndroidTvFamily.create(
                    context.getString(R.string.tv_key_mode),
                    folder,
                    vault,
                    dialer,
                    new NsdBrowser(context),
                    limits,
                    adb
                ),
                SamsungFamily.create(folder, vault, dialer, network, limits, tvs),
                RokuFamily.create(dialer, limits, () -> screen.get())
            )
        );
    }

    void showOn(Supplier<? extends Activity> next) {
        screen = next;
    }

    /** The page of {@code gone} ended; another one may already be on the screen. */
    void leave(Supplier<? extends Activity> gone) {
        if (screen == gone) {
            screen = () -> null;
        }
    }
}
