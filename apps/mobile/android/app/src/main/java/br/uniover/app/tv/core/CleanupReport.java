package br.uniover.app.tv.core;

import java.util.List;

/** What a cleanup did, as the agent reports it. Memory in MB, {@code null} when the TV did not tell it. */
public record CleanupReport(List<String> closedPackages, Integer memoryBeforeMb, Integer memoryAfterMb, List<String> failedSteps) {

    /** Never negative: something may have opened meanwhile. */
    public Integer freedMb() {
        return memoryBeforeMb == null || memoryAfterMb == null ? null : Math.max(0, memoryAfterMb - memoryBeforeMb);
    }
}
