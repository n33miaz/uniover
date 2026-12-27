package br.uniover.app.vacuum;

/** A robot of a search as the page sees it. Without {@code known} the app only shows it, and sends it nothing. */
record FoundRobot(String id, String family, String name, String version, boolean known) {}
