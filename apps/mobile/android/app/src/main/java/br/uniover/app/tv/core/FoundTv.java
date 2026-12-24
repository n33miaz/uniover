package br.uniover.app.tv.core;

/** A TV of the last searches as the page sees it: an opaque id that expires, never an address. */
public record FoundTv(String id, String family, String name) {}
