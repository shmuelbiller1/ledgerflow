// Where the app reads its version from package.json. Keep the named import: a default import packs the whole file
// (scripts, dependency list) into the server build just to read one number.
import { version } from '../../package.json';

export const APP_VERSION: string = version;
