// Running inside a web page. Same names as ../platform.js.

export const IN_PAGE = true;

/** A page has no .env file, so sources that need a key are left out. */
export const env = {};

export { adapt } from './sources.js';
