package br.uniover.app.files;

import android.database.sqlite.SQLiteFullException;
import android.system.ErrnoException;
import android.system.OsConstants;

/** Android wraps the reason of a failed write in other exceptions. */
final class DiskFull {

    private DiskFull() {}

    static boolean is(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLiteFullException) {
                return true;
            }
            if (cause instanceof ErrnoException) {
                int errno = ((ErrnoException) cause).errno;
                return errno == OsConstants.ENOSPC || errno == OsConstants.EDQUOT;
            }
        }
        return false;
    }
}
