package br.uniover.app.tv.core;

import android.content.Context;
import android.content.SharedPreferences;
import java.time.LocalDate;

/** How many commands went to TVs today, and nothing about them. */
final class CommandCounter {

    private static final String DAY = "day";
    private static final String COUNT = "count";

    private final SharedPreferences stored;

    CommandCounter(Context context) {
        stored = context.getSharedPreferences("tv-commands", Context.MODE_PRIVATE);
    }

    synchronized void add() {
        stored.edit().putString(DAY, today()).putInt(COUNT, count() + 1).apply();
    }

    synchronized int count() {
        return today().equals(stored.getString(DAY, null)) ? stored.getInt(COUNT, 0) : 0;
    }

    private static String today() {
        return LocalDate.now().toString();
    }
}
