package br.uniover.app.files;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.database.sqlite.SQLiteFullException;
import android.system.ErrnoException;
import android.system.OsConstants;
import java.io.IOException;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class DiskFullTest {

    @Test
    public void findsNoRoomUnderTheExceptionsThatWrapIt() {
        assertTrue(DiskFull.is(wrapped(new ErrnoException("write", OsConstants.ENOSPC))));
        assertTrue(DiskFull.is(wrapped(new ErrnoException("write", OsConstants.EDQUOT))));
        assertTrue(DiskFull.is(wrapped(new SQLiteFullException())));
    }

    @Test
    public void anyOtherFailureIsNotAFullDisk() {
        assertFalse(DiskFull.is(wrapped(new ErrnoException("write", OsConstants.EIO))));
        assertFalse(DiskFull.is(wrapped(new IOException("No space left on device"))));
        assertFalse(DiskFull.is(null));
    }

    private static Exception wrapped(Throwable cause) {
        return new IOException("write", new RuntimeException(cause));
    }
}
