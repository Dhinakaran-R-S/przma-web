/**
 * Switches for features that are built but not offered.
 *
 * vaultEncryption — OFF for now (decided December 2026): the backend has no part
 * in it, and it is to be designed properly later. While off:
 *   - nothing new is encrypted and nobody is asked to set it up;
 *   - files that were already encrypted can still be unlocked and opened;
 *   - the backup of notes and canvas boards is off too, because it only ever
 *     uploads encrypted (it must not send notes as readable text).
 *
 * An object, so tests can switch a feature on.
 */
export const features = {
  vaultEncryption: false,
};
