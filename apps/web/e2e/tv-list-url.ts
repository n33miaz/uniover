/**
 * The list of TVs of the account, with or without a query: a glob that ends in `/tvs` does not match
 * `?followsJoined=true`. The routes of one TV stay out.
 */
export const TV_LIST_URL = /\/api\/v1\/tv\/tvs(\?.*)?$/;
