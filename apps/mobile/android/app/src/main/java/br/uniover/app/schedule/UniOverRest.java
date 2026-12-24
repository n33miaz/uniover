package br.uniover.app.schedule;

import android.content.Context;
import android.os.Build;
import br.uniover.app.tv.core.TvError;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/** Lets the site ask for one reminder at the end of the rest of a workout, which the phone gives with the screen locked. */
@CapacitorPlugin(
    name = UniOverRest.NAME,
    permissions = @Permission(alias = SchedulePlugin.NOTICES, strings = { SchedulePlugin.NOTICES_PERMISSION })
)
public class UniOverRest extends SchedulePlugin {

    static final String NAME = "UniOverRest";
    /** What {@code MainActivity} is told when the person touches the notification. */
    public static final String OPEN = "br.uniover.app.schedule.OPEN_WORKOUT";
    /** The page of the workout in the site. */
    public static final String WORKOUT = "/treino/sessao";

    /** What the tests replace: the clock and the version of Android. */
    interface Parts {
        long now();

        int sdk();
    }

    static Parts parts = new Parts() {
        @Override
        public long now() {
            return System.currentTimeMillis();
        }

        @Override
        public int sdk() {
            return Build.VERSION.SDK_INT;
        }
    };

    private RestReminder reminder;

    /** Nothing is kept between two uses, so the page and the alarm may each have their own. */
    static RestReminder reminder(Context context) {
        return new RestReminder(
            new RestAlarm(context),
            new RestNotices(context),
            new RestLimits(),
            () -> parts.now(),
            () -> Schedule.visible
        );
    }

    @Override
    public void load() {
        reminder = reminder(getContext().getApplicationContext());
    }

    /** Reminds {@code at} (ms since 1970), in place of the rest before. It is set before the question about notifications. */
    @PluginMethod
    public void set(PluginCall call) {
        if (refused(call)) {
            return;
        }
        Long at = call.getLong("at");
        if (at == null) {
            reject(call, TvError.INVALID);
            return;
        }
        try {
            reminder.set(at);
        } catch (TvError e) {
            reject(call, e.code);
            return;
        }
        resolveAskingForNotices(call, parts.sdk());
    }

    /** Also takes away the notification of a rest that ended. */
    @PluginMethod
    public void cancel(PluginCall call) {
        if (refused(call)) {
            return;
        }
        reminder.cancel();
        call.resolve();
    }

    @Override
    protected void handleOnStart() {
        reminder.opened();
    }
}
