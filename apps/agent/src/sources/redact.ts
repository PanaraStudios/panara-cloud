const MIN_SECRET_LENGTH = 4;

// Removes secrets and URL userinfo (https://user:token@host) from text that
// is about to be logged or reported.
export const redact = (
	text: string,
	secrets: (string | undefined | null)[] = [],
) => {
	// Matched from "://" and not from the scheme before it: a pattern that
	// begins with the scheme's letters reads a long run of letters again from
	// each of its characters, a second for 32 KiB and four times that for 64.
	let result = text.replace(/(:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/g, "$1***@");
	for (const secret of secrets) {
		if (secret && secret.length >= MIN_SECRET_LENGTH) {
			result = result.split(secret).join("***");
		}
	}
	return result;
};
