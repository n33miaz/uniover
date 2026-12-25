package br.uniover.app.tv.core;

/**
 * A TV of the last searches as the page sees it: an opaque id, never an address. The id is the one of the paired TV when the
 * device proved to be it, and otherwise a new one that expires.
 */
public record FoundTv(String id, String family, String name) {}
