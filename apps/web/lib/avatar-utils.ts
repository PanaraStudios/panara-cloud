/**
 * Checks if the given avatar value represents a solid color in hexadecimal format.
 *
 * @param value Avatar value to check.
 *
 * @return True if the avatar is a solid color, false otherwise.
 */
export function isSolidColorAvatar(value?: string | null) {
	return (
		(value?.startsWith("#") && /^#[0-9A-Fa-f]{6}$/.test(value)) ||
		value?.startsWith("color:") ||
		false
	);
}

/**
 * Gets the avatar type for form selection (RadioGroup value).
 *
 * @param value Avatar value.
 *
 * @return "upload" for base64 images, "color" for solid colors, or the original value for other types.
 */
export function getAvatarType(value?: string | null) {
	if (!value) return "";

	if (isUploadedAvatar(value)) return "upload";
	if (isSolidColorAvatar(value)) return "color";

	return value;
}

/**
 * Whether the avatar is an uploaded image: a pending upload preview (data URL)
 * or a file served from Convex storage.
 */
export function isUploadedAvatar(value?: string | null) {
	return Boolean(
		value?.startsWith("data:") || value?.includes("/api/storage/"),
	);
}

/** Panara Cloud's own avatars: flat figures cut from the Panara Studio mark. */
export const PRESET_AVATARS = [
	"/avatars/mark-violet.svg",
	"/avatars/mark-night.svg",
	"/avatars/mark-halo.svg",
	"/avatars/mark-lilac.svg",
	"/avatars/mark-mist.svg",
	"/avatars/arm-north.svg",
	"/avatars/arm-east.svg",
	"/avatars/arm-south.svg",
	"/avatars/arm-west.svg",
	"/avatars/arms-cross.svg",
	"/avatars/arms-pair.svg",
	"/avatars/arms-three.svg",
] as const;

// Up to 0.1.10 the presets were isometric block figures; a member who picked
// one keeps a picture: each old file maps to the new avatar in its place.
const RETIRED_AVATARS = [
	"cube",
	"tower",
	"step",
	"stairs",
	"slab",
	"corner",
	"arch",
	"pyramid",
	"tee",
	"bridge",
	"pair",
	"cross",
];

/** The image to show for a stored avatar value. */
export function avatarSrc<T extends string | null | undefined>(value: T) {
	const retired = value?.match(/^\/avatars\/block-([a-z]+)\.svg$/)?.[1];
	const index = retired ? RETIRED_AVATARS.indexOf(retired) : -1;
	return (index >= 0 ? PRESET_AVATARS[index] : value) as T;
}
