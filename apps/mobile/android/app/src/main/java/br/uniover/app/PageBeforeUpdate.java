package br.uniover.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;

/**
 * The page to open again after an update of the app. Android ends the process that it replaces and drops the saved state of
 * the activity, so the address is also on disk, with the time of the installation that wrote it.
 */
final class PageBeforeUpdate {

    private static final String PAGE = "page";
    private static final String INSTALLED = "installed";

    private final SharedPreferences stored;
    private final long installed;

    PageBeforeUpdate(Context context) {
        stored = context.getSharedPreferences("page-before-update", Context.MODE_PRIVATE);
        try {
            installed = context.getPackageManager().getPackageInfo(context.getPackageName(), 0).lastUpdateTime;
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException(e);
        }
    }

    void keep(String page) {
        stored.edit().putString(PAGE, page).putLong(INSTALLED, installed).apply();
    }

    /** {@code null} when the page was of this same installation: the app was only closed. */
    String find() {
        return stored.getLong(INSTALLED, installed) == installed ? null : stored.getString(PAGE, null);
    }

    void forget() {
        stored.edit().clear().apply();
    }
}
