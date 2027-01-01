package br.uniover.app.seal;

import android.app.AlertDialog;
import android.text.InputType;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import androidx.appcompat.app.AppCompatActivity;
import androidx.lifecycle.Lifecycle;
import br.uniover.app.tv.core.TvError;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

/**
 * Where the person types the code that the PC shows, one window at a time. It is of the app and not of the page, which can neither
 * fill nor read it.
 */
public final class CodeWindow {

    /** Ids of texts. {@code text} has to say that the code is on the screen of the PC. */
    public record Words(int title, int text, int wrong, int cancel, int confirm) {}

    private static final int TRIES = 5;
    /** The margin of the text of a dialog of Android. */
    private static final int MARGIN_DP = 24;

    private final Supplier<AppCompatActivity> screen;
    private final Words words;
    private final AtomicReference<Request> last = new AtomicReference<>();

    public CodeWindow(Supplier<AppCompatActivity> screen, Words words) {
        this.screen = screen;
        this.words = words;
    }

    /** From here on {@link #cancel} and the next request end this one, even before its window opens. */
    public Request next() {
        Request next = new Request();
        cancel(last.getAndSet(next));
        return next;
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

        private Request() {}

        /** Returns when the person typed the code of {@code seal}. Never on the main thread. */
        public void ask(KeySeal seal) throws TvError {
            AppCompatActivity activity = screen.get();
            activity.runOnUiThread(() -> {
                if (!activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) {
                    end.complete(TvError.HIDDEN);
                } else if (!end.isDone()) {
                    open(activity, seal);
                }
            });
            String refusal = end.join();
            if (refusal != null) {
                throw new TvError(refusal);
            }
        }

        private void open(AppCompatActivity activity, KeySeal seal) {
            EditText field = new EditText(activity);
            field.setId(android.R.id.edit);
            field.setSingleLine();
            field.setInputType(
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            );
            // What is typed stays in the app: the keyboard does not learn it and no service fills or saves it.
            field.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
            AlertDialog window = new AlertDialog.Builder(activity)
                .setTitle(words.title())
                .setMessage(words.text())
                .setPositiveButton(words.confirm(), null)
                .setNegativeButton(words.cancel(), null)
                .setOnDismissListener(dialog -> end.complete(TvError.CANCELLED))
                .create();
            int margin = Math.round(MARGIN_DP * activity.getResources().getDisplayMetrics().density);
            window.setView(field, margin, 0, margin, 0);
            // The person goes to look at the PC: a touch outside does not lose what was typed.
            window.setCanceledOnTouchOutside(false);
            window.show();
            int[] wrong = { 0 };
            // Set after the window is shown, or the button would close it by itself.
            window.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> {
                if (seal.isCode(field.getText().toString())) {
                    end.complete(null);
                } else if (++wrong[0] == TRIES) {
                    end.complete(TvError.CODE_REFUSED);
                } else {
                    field.setError(activity.getString(words.wrong()));
                }
            });
            end.thenRun(() -> activity.runOnUiThread(window::dismiss));
        }
    }
}
