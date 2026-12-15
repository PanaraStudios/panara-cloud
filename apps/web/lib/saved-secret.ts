/** Stored credentials come back from the backend as this mask, and the
    backend keeps the stored value when the mask is sent back. The form shows
    the field empty with "Saved" in it instead, and sends the mask again when
    it is left empty. Matches `SECRET_MASK` in the backend's providerConfig. */
export const SAVED_SECRET = "********";

/** The value a form shows for a stored credential: empty when it is saved. */
export function shownSecret(value: string | undefined) {
	return value === undefined || value === SAVED_SECRET ? "" : value;
}

/** The value a form sends: the mask when editing and the field is empty. */
export function sentSecret(value: string, editing: boolean) {
	return editing && value === "" ? SAVED_SECRET : value;
}
