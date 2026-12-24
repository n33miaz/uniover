package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Looper;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.shadows.ShadowAlertDialog;

@RunWith(RobolectricTestRunner.class)
public class RokuHelpTest {

    @Test
    public void showsWhereToEnableTheControlOneDialogAtATime() {
        Activity activity = Robolectric.buildActivity(Activity.class).setup().get();
        RokuHelp help = new RokuHelp(() -> activity);
        help.run();
        help.run();
        Shadows.shadowOf(Looper.getMainLooper()).idle();
        AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
        assertNotNull(dialog);
        assertTrue(dialog.isShowing());
        assertEquals(RokuHelp.TEXT, Shadows.shadowOf(dialog).getMessage().toString());
        assertEquals(1, ShadowAlertDialog.getShownDialogs().size());
    }

    @Test
    public void aClosedScreenShowsNothing() {
        Activity activity = Robolectric.buildActivity(Activity.class).setup().get();
        activity.finish();
        new RokuHelp(() -> activity).run();
        new RokuHelp(() -> null).run();
        Shadows.shadowOf(Looper.getMainLooper()).idle();
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
    }
}
