package br.uniover.app.tv.adb;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvApp;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.junit.Test;

public class AppNamesTest {

    @Test
    public void aKnownPackageHasItsNameAndOneLikeItDoesNot() {
        assertEquals("Disney+", AppNames.name("com.disney.disneyplus"));
        assertEquals("Disneyplus", AppNames.name("com.example.disneyplus"));
    }

    @Test
    public void anUnknownPackageIsNamedByItsLastPartThatSaysSomething() {
        assertEquals("Player", AppNames.name("com.example.player"));
        assertEquals("Player", AppNames.name("com.example.player.Android.TV"));
        assertEquals("Meu Player", AppNames.name("com.example._meu__player_"));
        assertEquals("MyPlayer", AppNames.name("com.example.myPlayer"));
    }

    /** The first part never names an app. */
    @Test
    public void withoutSuchAPartTheSecondOneIsTheName() {
        assertEquals("Tv", AppNames.name("example.tv"));
        assertEquals("Mobile", AppNames.name("example.mobile.app"));
    }

    @Test
    public void aNameIsCutAt100Characters() {
        String longest = "A" + "b".repeat(99);
        assertEquals(longest, AppNames.name("com.example." + longest));
        assertEquals(longest, AppNames.name("com.example." + longest + "b"));
    }

    @Test
    public void partsOfTheSystemAreHiddenInAnyCase() {
        for (String name : List.of(
            "com.tcl.player",
            "COM.TCL.player",
            "com.google.android.tv.remote.service",
            "com.example.SetupWizard",
            "com.example.factorytest"
        )) {
            assertFalse(name, AppNames.isShown(name));
        }
        for (String name : List.of("com.tclapp.player", "com.example.com.tcl.player", "com.example.setup")) {
            assertTrue(name, AppNames.isShown(name));
        }
    }

    @Test
    public void eachGroupIsByNameInAnyCaseAndThenByPackage() {
        assertEquals(
            List.of(
                new TvApp("com.example.zebra", "Zebra"),
                new TvApp("com.example.alfa", "Alfa"),
                new TvApp("net.example.alfa", "Alfa"),
                new TvApp("com.example.beto", "Beto"),
                new TvApp("com.example.bZeta", "BZeta")
            ),
            AppNames.describe(
                List.of("com.example.bZeta", "net.example.alfa", "com.example.zebra", "com.example.beto", "com.example.alfa"),
                List.of("com.example.zebra", "com.example.absent")
            )
        );
    }

    @Test
    public void listsUpToTheLimitAndTheOwnOnesStay() {
        assertEquals(List.of(), AppNames.describe(List.of(), List.of()));
        List<String> packages = new ArrayList<>();
        for (int i = 0; i < AppNames.APPS_MAX; i++) {
            packages.add(String.format(Locale.ROOT, "com.example.app%03d", i));
        }
        assertEquals(AppNames.APPS_MAX, AppNames.describe(packages, List.of()).size());
        packages.add("com.example.zebra");
        List<TvApp> apps = AppNames.describe(packages, List.of("com.example.zebra"));
        assertEquals(AppNames.APPS_MAX, apps.size());
        assertEquals("com.example.zebra", apps.get(0).id());
        assertEquals("com.example.app498", apps.get(apps.size() - 1).id());
    }
}
