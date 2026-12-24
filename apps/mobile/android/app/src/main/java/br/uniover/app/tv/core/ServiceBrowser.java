package br.uniover.app.tv.core;

/** Finds the services TVs announce on the network. Blocks until the search stops. */
public interface ServiceBrowser {
    void browse(String type, TvSearch search);
}
