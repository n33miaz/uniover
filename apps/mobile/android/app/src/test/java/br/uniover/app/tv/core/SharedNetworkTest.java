package br.uniover.app.tv.core;

import static android.net.NetworkCapabilities.TRANSPORT_CELLULAR;
import static android.net.NetworkCapabilities.TRANSPORT_WIFI;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.net.Network;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** The page, the timers and the wake packet of a PC look at the same network. */
@RunWith(RobolectricTestRunner.class)
@Config(shadows = FakeConnectivity.class)
public class SharedNetworkTest {

    /** The plugin without its page. */
    public static final class Page extends UniOverTv {

        @Override
        public Context getContext() {
            return RuntimeEnvironment.getApplication();
        }
    }

    private Network wifi;

    @Before
    public void setUp() {
        FakeConnectivity.reset();
        FakeConnectivity.active = FakeConnectivity.connect("10.20.30.40", TRANSPORT_CELLULAR);
        wifi = FakeConnectivity.connect("192.168.40.23", TRANSPORT_WIFI);
    }

    private static Page open() {
        Page page = new Page();
        page.load();
        return page;
    }

    @Test
    public void thePageWatchesTheNetworkOfTheStack() {
        Page page = open();
        assertSame(TvStack.of(page.getContext()).network, page.network);
        assertTrue(FakeConnectivity.callbacks() > 0);
        page.handleOnDestroy();
        assertEquals(0, FakeConnectivity.callbacks());
    }

    @Test
    public void aPageThatEndsLeavesTheWatchOfTheNextOne() {
        Page old = open();
        int each = FakeConnectivity.callbacks();
        Page next = open();
        old.handleOnDestroy();
        assertEquals(each, FakeConnectivity.callbacks());
        next.handleOnDestroy();
        assertEquals(0, FakeConnectivity.callbacks());
    }

    @Test
    public void wakesAPcOverTheWifiWhenMobileDataIsTheDefault() throws Exception {
        LocalWake wake = new LocalWake(RuntimeEnvironment.getApplication());
        assertTrue(wake.hasNetwork());
        assertEquals("192.168.40.255", wake.target().getHostAddress());
        FakeConnectivity.disconnect(wifi);
        assertFalse(wake.hasNetwork());
    }
}
