package br.uniover.app.seal;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.app.AlertDialog;
import android.content.ComponentName;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.widget.EditText;
import androidx.appcompat.app.AppCompatActivity;
import br.uniover.app.R;
import br.uniover.app.tv.core.TvError;
import java.util.ArrayDeque;
import java.util.Queue;
import java.util.concurrent.FutureTask;
import java.util.concurrent.locks.LockSupport;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.shadows.ShadowAlertDialog;

/** The window by itself. What each plugin does with it is in the tests of the plugin. */
@RunWith(RobolectricTestRunner.class)
public class CodeWindowTest {

    private final Queue<Runnable> queue = new ArrayDeque<>();
    private ActivityController<AppCompatActivity> controller;
    private AppCompatActivity shown;
    private CodeWindow window;

    @Before
    public void setUp() {
        ComponentName name = new ComponentName(RuntimeEnvironment.getApplication(), AppCompatActivity.class);
        Shadows.shadowOf(RuntimeEnvironment.getApplication().getPackageManager()).addActivityIfNotPresent(name);
        controller = Robolectric.buildActivity(AppCompatActivity.class).create().start().resume();
        shown = controller.get();
        CodeWindow.Words words = new CodeWindow.Words(
            R.string.tv_access_title,
            R.string.tv_access_code,
            R.string.tv_access_unnamed,
            R.string.tv_access_wrong,
            R.string.tv_access_cancel,
            R.string.tv_access_confirm
        );
        window = new CodeWindow(() -> shown, words, 60_000, new WrongCodes(SystemClock::elapsedRealtime), queue::add);
    }

    private static void idle() {
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }

    /** How the request ends: a code, or {@code null} after the right one. */
    private FutureTask<String> ask() throws Exception {
        JSONArray values = KeySealTest.vector(0).getJSONArray("values");
        KeySeal.Purpose purpose = new KeySeal.Purpose(values.getString(0), Pattern.compile(".+"));
        KeySeal seal = new KeySeal(purpose, values.getString(1), values.getString(2), values.getString(3), values.getString(4));
        CodeWindow.Request request = window.next();
        FutureTask<String> end = new FutureTask<>(() -> {
            try {
                request.ask(seal, "Sala");
                return null;
            } catch (TvError e) {
                return e.code;
            }
        });
        new Thread(end).start();
        return end;
    }

    /** Runs the main thread until the request ends, or until its window opens. */
    private static AlertDialog open(FutureTask<String> end) {
        for (int i = 0; i < 10_000 && !end.isDone(); i++) {
            idle();
            AlertDialog latest = ShadowAlertDialog.getLatestAlertDialog();
            if (latest != null && latest.isShowing()) {
                return latest;
            }
            LockSupport.parkNanos(1_000_000);
        }
        return null;
    }

    private void isHidden() throws Exception {
        FutureTask<String> end = ask();
        assertNull("no window", open(end));
        assertEquals(TvError.HIDDEN, end.get());
    }

    @Test
    public void withoutAnActivityNothingOpens() throws Exception {
        shown = null;
        isHidden();
    }

    @Test
    public void nothingOpensOverAnActivityThatIsEnding() throws Exception {
        shown.finish();
        assertTrue("it is still started", shown.isFinishing() && !shown.isDestroyed());
        isHidden();
        controller.pause().stop().destroy();
        isHidden();
    }

    @Test
    public void whatWasTypedIsNotSavedAndLeavesWithTheWindow() throws Exception {
        for (int way : new int[] { AlertDialog.BUTTON_NEGATIVE, AlertDialog.BUTTON_POSITIVE }) {
            FutureTask<String> end = ask();
            AlertDialog dialog = open(end);
            EditText field = dialog.findViewById(android.R.id.edit);
            assertFalse(field.isSaveEnabled());
            field.setText(KeySealTest.vector(0).getString("code"));
            dialog.getButton(way).performClick();
            idle();
            assertEquals(way == AlertDialog.BUTTON_POSITIVE ? null : TvError.CANCELLED, end.get());
            assertFalse(dialog.isShowing());
            assertEquals("", field.getText().toString());
        }
    }

    @Test
    public void aScreenReaderSaysWhatTheFieldIsFor() throws Exception {
        View message = open(ask()).findViewById(android.R.id.message);
        assertEquals(android.R.id.edit, message.getLabelFor());
        window.cancel();
    }

    @Test
    public void aCallBehindAScreenThatWasLeftIsCancelled() throws Exception {
        window.leaveScreen();
        window.leaveScreen();
        queue.remove().run();
        assertEquals(TvError.CANCELLED, assertThrows(TvError.class, window::next).code);
        queue.remove().run();
        window.next();
    }
}
