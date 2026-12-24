package br.uniover.app.tv.core;

import java.util.List;

/** TV Livre on a TV now, with the fields of the agent contract ({@code tv.livre.state.v1}). */
public record LivreState(
    boolean supported,
    int sdk,
    boolean installed,
    String version,
    String publishedVersion,
    boolean isHome,
    String factoryLauncher,
    List<String> disabledPackages,
    List<App> apps,
    Integer launcherLevel,
    boolean applyDeferred,
    String notice
) {
    public record App(String name, boolean factory, boolean disabled) {}

    /** {@code deferred}: the settings arrived and wait for the home screen. {@code said}: a code for the person, or {@code null}. */
    public LivreState after(boolean deferred, String said, String published) {
        return new LivreState(
            supported, sdk, installed, version, published, isHome, factoryLauncher, disabledPackages, apps, launcherLevel, deferred, said
        );
    }
}
