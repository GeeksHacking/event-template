/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Prefix for the HTTP client's requests. Empty in every build: locally the
   * Vite proxy forwards /api and /auth, and in production the screens' Worker
   * does. Set it only if the topology changes to sibling subdomains, which
   * would also need CORS on the backend
   * (.scratch/db-hosting/issues/03-cloudflare-frontend.md:17).
   */
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_GEEKYKEY_PUBLIC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
