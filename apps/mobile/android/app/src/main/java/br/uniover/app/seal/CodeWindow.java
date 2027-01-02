package br.uniover.app.seal;

import android.app.AlertDialog;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.widget.AppCompatEditText;
import androidx.lifecycle.Lifecycle;
import br.uniover.app.tv.core.TvError;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Where the person types the code that the PC shows, one window at a time. It is of the app and not of the page, which can neither
 * fill nor read it.
 */
public final class CodeWindow {

    /** A plugin with a window of these. The main activity tells every one of them when the site shows another screen. */
    public interface Owner {
        CodeWindow codeWindow();
    }

    /**
     * Ids of texts. {@code text} has to say that the code is on the screen of the PC, and its {@code %1$s} is the name of what is
     * given; {@code unnamed} goes there when it has no name.
     */
    public record Words(int title, int text, int unnamed, int wrong, int cancel, int confirm) {}

    /** The margin of the text of a dialog of Android. */
    private static final int MARGIN_DP = 24;

    private final Supplier<AppCompatActivity> screen;
    private final Words words;
    private final long lifeMs;
    private final WrongCodes wrongCodes;
    private final Executor queue;
    private final AtomicReference<Request> last = new AtomicReference<>();
    /** How many times the page, or its screen, became another one. */
    private final AtomicInteger screensLeft = new AtomicInteger();
    /** The same count, as the queue of the plugins reaches each change: behind it, a call is of a screen that is gone. */
    private volatile int screensLeftInQueue;

    /**
     * {@code lifeMs}: how long a request may take in all. {@code wrongCodes}: the one of the app. {@code queue}: where the calls
     * of the page wait for their turn.
     */
    public CodeWindow(Supplier<AppCompatActivity> screen, Words words, long lifeMs, WrongCodes wrongCodes, Executor queue) {
        this.screen = screen;
        this.words = words;
        this.lifeMs = lifeMs;
        this.wrongCodes = wrongCodes;
        this.queue = queue;
    }

    /**
     * From here on {@link #cancel} and the next request end this one, even before its window opens. Only from the queue.
     * {@link TvError#CANCELLED}: the call is of a screen that is gone.
     */
    public Request next() throws TvError {
        Request next = new Request();
        cancel(last.getAndSet(next));
        // After the request is the last one, so that a screen that is left from here on ends it.
        if (screensLeft.get() != screensLeftInQueue) {
            throw new TvError(TvError.CANCELLED);
        }
        return next;
    }

    /** The page, or its screen, became another one. Ends the request of the old one and the calls that it left in the queue. */
    public void leaveScreen() {
        int left = screensLeft.incrementAndGet();
        cancel();
        queue.execute(() -> screensLeftInQueue = left);
    }

    public void cancel() {
        cancel(last.getAndSet(null));
    }

    private static void cancel(Request request) {
        if (request != null) {
            request.end.complete(TvError.CANCELLED);
        }
    }

    public final class Request {

        /** A code of refusal, or {@code null} after the right code. Only the first end counts. */
        private final CompletableFuture<String> end = new CompletableFuture<>();
        /** This clock also runs while the phone sleeps. */
        private final long startedAt = SystemClock.elapsedRealtime();

        private Request() {}

        private long left() {
            return lifeMs - (SystemClock.elapsedRealtime() - startedAt);
        }

        /**
         * Returns when the person typed the code of {@code seal}. Never on the main thread. {@code name}: how this phone calls what
         * is given, never a text of the page.
         */
        public void ask(KeySeal seal, String name) throws TvError {
            hear(seal, activity -> open(activity, seal, name));
        }

        /**
         * The same refusals of {@link #ask}, and no window: nothing proves whose key {@code seal} has. Only for a build that gives up
         * the code.
         */
        public void skip(KeySeal seal) throws TvError {
            hear(seal, activity -> end.complete(null));
        }

        /** {@code question} runs on the main thread, on a screen that can show it, and has to end the request. */
        private void hear(KeySeal seal, Consumer<AppCompatActivity> question) throws TvError {
            AppCompatActivity activity = screen.get();
            if (activity == null) {
                throw new TvError(TvError.HIDDEN);
            }
            Handler main = new Handler(Looper.getMainLooper());
            Runnable late = () -> end.complete(TvError.CANCELLED);
            main.postDelayed(late, Math.max(0, left()));
            activity.runOnUiThread(() -> {
                if (wrongCodes.isRefused(seal.delivery())) {
                    end.complete(TvError.CODE_REFUSED);
                } else if (!canShow(activity)) {
                    end.complete(TvError.HIDDEN);
                } else if (!end.isDone()) {
                    question.accept(activity);
                }
            });
            String refusal = end.join();
            main.removeCallbacks(late);
            if (refusal != null) {
                throw new TvError(refusal);
            }
        }

        /** An activity that is ending may still be started, and a window over it would end the app. */
        private static boolean canShow(AppCompatActivity activity) {
            boolean started = activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED);
            return started && !activity.isFinishing() && !activity.isDestroyed();
        }

        private void open(AppCompatActivity activity, KeySeal seal, String name) {
            EditText field = new CodeField(activity);
            AlertDialog window = new AlertDialog.Builder(activity)
                .setTitle(words.title())
                .setMessage(activity.getString(words.text(), name == null ? activity.getString(words.unnamed()) : name))
                .setPositiveButton(words.confirm(), null)
                .setNegativeButton(words.cancel(), null)
                .setOnDismissListener(dialog -> end.complete(TvError.CANCELLED))
                .create();
            int margin = Math.round(MARGIN_DP * activity.getResources().getDisplayMetrics().density);
            window.setView(field, margin, 0, margin, 0);
            // The person goes to look at the PC: a touch outside does not lose what was typed.
            window.setCanceledOnTouchOutside(false);
            // Not in a screenshot, a recording or the list of recent apps.
            window.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            window.show();
            // The message is the name of the field for a screen reader.
            window.findViewById(android.R.id.message).setLabelFor(field.getId());
            // Set after the window is shown, or the button would close it by itself.
            window.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> {
                if (left() <= 0) {
                    // The phone slept, and the timer with it.
                    end.complete(TvError.CANCELLED);
                } else if (seal.isCode(field.getText().toString())) {
                    end.complete(null);
                } else if (wrongCodes.add(seal.delivery())) {
                    end.complete(TvError.CODE_REFUSED);
                } else {
                    field.setError(activity.getString(words.wrong()));
                }
            });
            end.thenRun(() ->
                activity.runOnUiThread(() -> {
                    field.getText().clear();
                    window.dismiss();
                })
            );
        }
    }

    /** What is typed stays in the window: the keyboard does not learn it, nothing fills or saves it and it is not copied. */
    private static final class CodeField extends AppCompatEditText {

        CodeField(Context context) {
            super(context);
            setId(android.R.id.edit);
            setSingleLine();
            setInputType(
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            );
            setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
            setSaveEnabled(false);
            // After the type of the text, which turns it on. A long press would drag the text, or offer it to other apps.
            setLongClickable(false);
        }

        // The menu, the keys of a keyboard, the input method and the accessibility services all end here.
        @Override
        public boolean onTextContextMenuItem(int id) {
            return id == android.R.id.copy || id == android.R.id.cut || id == android.R.id.shareText || super.onTextContextMenuItem(id);
        }
    }
}
