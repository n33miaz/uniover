package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.view.KeyEvent;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class VolumeKeysTest {

    private static final int UP = KeyEvent.KEYCODE_VOLUME_UP;
    private static final int DOWN = KeyEvent.KEYCODE_VOLUME_DOWN;

    private final List<String> delivered = new ArrayList<>();
    private final VolumeKeys keys = new VolumeKeys((up, repeat) -> delivered.add((up ? "up" : "down") + (repeat ? "+" : "")));

    @Test
    public void leavesTheKeysToThePhoneByDefault() {
        assertFalse(press(UP, 0, 0));
        assertFalse(release(UP, 50));
        assertFalse(press(DOWN, 0, 100));
        assertEquals(Collections.emptyList(), delivered);
    }

    @Test
    public void takesAndDeliversTheTwoKeysWhileOn() {
        keys.enable(VolumeKeys.DEFAULT_REPEAT_MS);
        assertTrue(press(UP, 0, 0));
        assertTrue(release(UP, 50));
        assertTrue(press(DOWN, 0, 100));
        assertTrue(release(DOWN, 150));
        assertEquals(Arrays.asList("up", "down"), delivered);
    }

    @Test
    public void neverTakesAnotherKey() {
        keys.enable(VolumeKeys.DEFAULT_REPEAT_MS);
        assertFalse(press(KeyEvent.KEYCODE_VOLUME_MUTE, 0, 0));
        assertFalse(press(KeyEvent.KEYCODE_BACK, 0, 0));
        assertEquals(Collections.emptyList(), delivered);
    }

    @Test
    public void boundsTheRepeatOfALongPress() {
        keys.enable(250);
        assertTrue(press(UP, 0, 0));
        // Android repeats a held key about every 50 ms.
        int count = 1;
        for (long time = 500; time <= 1000; time += 50) {
            assertTrue(press(UP, count++, time));
        }
        assertEquals(Arrays.asList("up", "up+", "up+", "up+"), delivered);
    }

    @Test
    public void keepsTheRepeatIntervalInsideTheLimits() {
        keys.enable(0);
        press(UP, 0, 0);
        press(UP, 1, VolumeKeys.MIN_REPEAT_MS - 1);
        assertEquals(1, delivered.size());
        press(UP, 2, VolumeKeys.MIN_REPEAT_MS);
        assertEquals(2, delivered.size());

        keys.enable(Long.MAX_VALUE);
        press(UP, 0, 10_000);
        press(UP, 1, 10_000 + VolumeKeys.MAX_REPEAT_MS);
        assertEquals(4, delivered.size());
    }

    @Test
    public void aPressStaysWithWhoeverGotItsStart() {
        // Started on the phone: turning on in the middle does not take it.
        assertFalse(press(UP, 0, 0));
        keys.enable(VolumeKeys.DEFAULT_REPEAT_MS);
        assertFalse(press(UP, 1, 500));
        assertFalse(release(UP, 550));

        // Started on the page: turning off in the middle neither delivers it nor moves the phone's volume.
        assertTrue(press(UP, 0, 1000));
        keys.disable();
        assertTrue(press(UP, 1, 1500));
        assertTrue(release(UP, 1550));
        assertEquals(Collections.singletonList("up"), delivered);

        // The next press is the phone's again.
        assertFalse(press(UP, 0, 2000));
        assertFalse(release(UP, 2050));
    }

    private boolean press(int code, int repeat, long time) {
        return keys.handle(new KeyEvent(0, time, KeyEvent.ACTION_DOWN, code, repeat));
    }

    private boolean release(int code, long time) {
        return keys.handle(new KeyEvent(0, time, KeyEvent.ACTION_UP, code, 0));
    }
}
