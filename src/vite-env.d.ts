// Ambient declarations for the small subset of `vite/client` this project
// actually uses.
//
// The root tsconfig used to list "vite/client" in `compilerOptions.types`.
// That made *every* typecheck in the repo depend on Vite being installed —
// including the Vercel serverless function's typecheck, which runs against
// a production-only dependency install and therefore could not resolve it:
//
//   error TS2688: Cannot find type definition file for 'vite/client'
//
// Declaring the two things we rely on (stylesheet imports and `import.meta.env`)
// keeps the typecheck self-contained, so the server bundle can be typechecked
// without the front-end toolchain present.
//
// If Vite ever grows a feature this project adopts, add the matching
// declaration here rather than reintroducing the `vite/client` dependency.

// Stylesheets are imported for their side effect only; Vite turns them into
// a JS module at build time.
declare module '*.css' {
  const css: string;
  export default css;
}

declare module '*.scss' {
  const css: string;
  export default css;
}

// Static assets imported as modules. This project references its images by
// URL string rather than by import, but the declaration keeps that option
// open without pulling in the whole of `vite/client`.
declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.jpg' {
  const src: string;
  export default src;
}

declare module '*.jpeg' {
  const src: string;
  export default src;
}

declare module '*.svg' {
  const src: string;
  export default src;
}

declare module '*.webp' {
  const src: string;
  export default src;
}

declare module '*.gif' {
  const src: string;
  export default src;
}

// `import.meta.env` — the values Vite statically replaces at build time.
interface ImportMetaEnv {
  readonly BASE_URL: string;
  readonly MODE: string;
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly SSR: boolean;
  readonly [key: string]: unknown;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
  readonly glob: (pattern: string) => Record<string, unknown>;
}
