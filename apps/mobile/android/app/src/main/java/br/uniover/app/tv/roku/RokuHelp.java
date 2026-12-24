package br.uniover.app.tv.roku;

import android.app.Activity;
import android.app.AlertDialog;
import java.util.function.Supplier;

/** Tells the person where the Roku enables the control by mobile apps, in one dialog at a time. */
final class RokuHelp implements Runnable {

    static final String TEXT =
        "O Roku não aceita controle pela rede. No Roku, abra Configurações > Sistema > Configurações avançadas do sistema > " +
        "Controle por aplicativos móveis > Acesso à rede e escolha Padrão ou Permissivo.";

    private final Supplier<? extends Activity> screen;
    /** Used only on the main thread. */
    private AlertDialog shown;

    RokuHelp(Supplier<? extends Activity> screen) {
        this.screen = screen;
    }

    @Override
    public void run() {
        Activity activity = screen.get();
        if (activity != null) {
            activity.runOnUiThread(() -> show(activity));
        }
    }

    private void show(Activity activity) {
        if (activity.isFinishing() || activity.isDestroyed() || (shown != null && shown.isShowing())) {
            return;
        }
        shown = new AlertDialog.Builder(activity).setMessage(TEXT).setPositiveButton(android.R.string.ok, null).show();
    }
}
