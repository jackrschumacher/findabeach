/// <reference types="vite/client" />

/** Set in vite.config.ts at build time. */
declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
declare const __APP_TAGGED__: boolean;
/** Commits since the tag in __APP_VERSION__ (0 = built from the tag itself). */
declare const __APP_AHEAD__: number;
