package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.TvApp;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/** Which apps of a TV the person sees and with which name, as in the agent ({@code core/tv/apps.py}): a TV tells only the package. */
final class AppNames {

    static final int APPS_MAX = 500;
    private static final int NAME_MAX = 100;

    private static final Map<String, String> KNOWN = Map.ofEntries(
        Map.entry("com.google.android.youtube.tv", "YouTube"),
        Map.entry("com.google.android.youtube.tvkids", "YouTube Kids"),
        Map.entry("com.google.android.youtube.tvmusic", "YouTube Music"),
        Map.entry("com.netflix.ninja", "Netflix"),
        Map.entry("com.amazon.amazonvideo.livingroom", "Prime Video"),
        Map.entry("com.disney.disneyplus", "Disney+"),
        Map.entry("com.wbd.stream", "Max"),
        Map.entry("com.spotify.tv.android", "Spotify"),
        Map.entry("com.android.vending", "Play Store"),
        Map.entry("com.android.tv.settings", "Configurações"),
        Map.entry("com.google.android.videos", "Google Play Filmes"),
        Map.entry("com.globo.globotv", "Globoplay"),
        Map.entry("tv.twitch.android.app", "Twitch"),
        Map.entry("com.plexapp.android", "Plex"),
        Map.entry("org.xbmc.kodi", "Kodi"),
        Map.entry("com.cnvs.apptv", "CineVS"),
        Map.entry("org.videolan.vlc", "VLC"),
        Map.entry("com.crunchyroll.crunchyroid", "Crunchyroll"),
        Map.entry("com.apple.atve.androidtv.appletv", "Apple TV"),
        Map.entry("tv.pluto.android", "Pluto TV"),
        Map.entry("com.cbs.ott", "Paramount+"),
        Map.entry("deezer.android.tv", "Deezer")
    );
    /** Parts of the system of a TV, not apps to open. */
    private static final List<String> HIDDEN_STARTS = List.of(
        "com.tcl.",
        "com.mediatek.",
        "com.droidlogic.",
        "com.android.managedprovisioning",
        "com.android.tv.feedback",
        "com.google.android.tvrecommendations",
        "com.google.android.tv.remote.service"
    );
    private static final List<String> HIDDEN_PARTS = List.of(
        "setupwraith",
        "setupwizard",
        "initsetup",
        "provision",
        "factory",
        "engineer"
    );
    /** Parts of a package that say nothing about the app. */
    private static final Set<String> GENERIC = Set.of("android", "tv", "app", "apps", "mobile", "client", "ninja", "ott");

    private AppNames() {}

    /** The apps the person installed ({@code own}) first, each group by name. */
    static List<TvApp> describe(Collection<String> packages, Collection<String> own) {
        return packages
            .stream()
            .filter(AppNames::isShown)
            .map(name -> new TvApp(name, name(name)))
            .sorted(
                Comparator.comparing((TvApp app) -> !own.contains(app.id()))
                    .thenComparing(app -> app.name().toLowerCase(Locale.ROOT))
                    .thenComparing(TvApp::id)
            )
            .limit(APPS_MAX)
            .collect(Collectors.toList());
    }

    private static boolean isShown(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        return HIDDEN_STARTS.stream().noneMatch(lower::startsWith) && HIDDEN_PARTS.stream().noneMatch(lower::contains);
    }

    /** The known name, or the last part of the package that says something ({@code com.example.my_player}: "My Player"). */
    static String name(String packageName) {
        String known = KNOWN.get(packageName);
        if (known != null) {
            return known;
        }
        String[] parts = packageName.split("\\.");
        String chosen = parts[1];
        for (int at = parts.length - 1; at > 0; at--) {
            if (!GENERIC.contains(parts[at].toLowerCase(Locale.ROOT))) {
                chosen = parts[at];
                break;
            }
        }
        List<String> words = new ArrayList<>();
        for (String word : chosen.split("_")) {
            if (!word.isEmpty()) {
                words.add(word.substring(0, 1).toUpperCase(Locale.ROOT) + word.substring(1));
            }
        }
        String name = String.join(" ", words);
        return name.substring(0, Math.min(NAME_MAX, name.length()));
    }
}
