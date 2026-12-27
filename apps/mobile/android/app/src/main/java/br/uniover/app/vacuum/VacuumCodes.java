package br.uniover.app.vacuum;

/** The refusals that only a robot vacuum has; the others are the ones of {@link br.uniover.app.tv.core.TvError}. */
public final class VacuumCodes {

    /** The app has no profile for this product, or does not speak this version of its protocol. Nothing was sent. */
    public static final String NOT_KNOWN = "not_known";

    // Why the maker of the platform did not give the key of a robot.
    /** The access id or the access secret is not the one of a project. */
    public static final String PROJECT_REFUSED = "project_refused";
    /** The project is of another data center. */
    public static final String WRONG_REGION = "wrong_region";
    /** The project does not see this robot. */
    public static final String NOT_LINKED = "not_linked";
    /** The trial of the project ended, or the project may not make this call. */
    public static final String PROJECT_ENDED = "project_ended";
    /** The maker did not answer in time. */
    public static final String OFFLINE = "offline";

    private VacuumCodes() {}
}
