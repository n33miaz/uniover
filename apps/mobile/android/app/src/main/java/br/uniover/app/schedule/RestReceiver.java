package br.uniover.app.schedule;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The rest ended. Android keeps the phone awake until this returns, which is all the work there is. */
public final class RestReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (RestAlarm.RING.equals(intent.getAction())) {
            UniOverRest.reminder(context.getApplicationContext()).ring(RestAlarm.atOf(intent));
        }
    }
}
