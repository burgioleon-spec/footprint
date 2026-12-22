// What differs between running on a computer (this file) and running inside a web page (in-page/platform.js).
import net from 'node:net';

// When a source has several addresses, Node gives each only 250 ms to answer before it drops
// that attempt. Sources on the other side of the world need longer than that.
net.setDefaultAutoSelectFamilyAttemptTimeout(1500);

export const IN_PAGE = false;

/** Keys and settings from .env. */
export const env = process.env;

/** Every source can be used as it is. */
export const adapt = (mod) => mod;
