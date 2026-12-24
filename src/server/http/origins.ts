/**
 * Which browser origins may call the API (CORS and the CSRF check), and the port to listen on
 * (F-01, moved from server.ts). Settings are read when called, so tests can pass their own.
 *
 * PR-018: the allowlist previously trusted every subdomain of shared hosting platforms
 * (*.run.app, *.web.app, *.googleusercontent.com, *.google.com, …) and any private-LAN
 * origin. Any tenant on those platforms — or any host on the LAN — could set a matching
 * Origin header and bypass CSRF. Now only explicitly configured origins (ALLOWED_ORIGINS,
 * APP_URL, this Vercel deployment) and loopback are trusted by default. The AI Studio
 * preview origin is trusted only when the app is actually running behind that proxy.
 * Private-LAN origins are allowed only outside production (development and local tests).
 */
export function createOriginCheck(env: NodeJS.ProcessEnv = process.env): (origin: string) => boolean {
  const allowedOriginsEnv = env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',').map(s => s.trim()) : null;

  const isAllowedOrigin = (origin: string): boolean => {
    if (!origin) return true;

    if (allowedOriginsEnv && allowedOriginsEnv.includes(origin)) {
      return true;
    }

    if (env.APP_URL && (origin === env.APP_URL || origin === env.APP_URL.replace(/\/$/, ''))) {
      return true;
    }

    // This project's own Vercel deployments (production and preview URLs Vercel sets at runtime)
    const vercelHosts = [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL].filter(Boolean);
    if (vercelHosts.some(host => origin === `https://${host}`)) {
      return true;
    }

    // Localhost & loopback — always allowed for local development
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/.test(origin)) {
      return true;
    }

    // AI Studio preview: trust the AI Studio origins only when the app is actually running
    // behind that proxy (APPLET_ID or IS_AI_STUDIO_PREVIEW set). Do not trust
    // every google.com or googleusercontent.com subdomain — those are shared platforms where
    // any tenant could craft an Origin header.
    if (isAiStudioProxy(env)) {
      if (/^https:\/\/([a-z0-9-]+\.)*(aistudio\.google\.com|ai\.studio)(:[0-9]+)?$/.test(origin)) {
        return true;
      }
    }

    // Private-LAN origins (192.168.x.x, 10.x.x.x, 172.16-31.x.x) for development on a
    // local network. Refused in production: a host on the LAN could otherwise bypass CSRF.
    if (env.NODE_ENV !== 'production' &&
        /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:[0-9]+)?$/.test(origin)) {
      return true;
    }

    return false;
  };
  return isAllowedOrigin;
}

/**
 * Running as an AI Studio preview: its origins are trusted and other sites may frame the app.
 * PR-018: NGINX_PORT alone is not proof of that. Any host with its own nginx in front may set it, and it
 * would have switched off the framing protection there; it only decides the port below.
 */
export function isAiStudioProxy(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.APPLET_ID || env.IS_AI_STUDIO_PREVIEW);
}

/**
 * Port Resolution:
 * In AI Studio preview containers, Nginx reverse proxy listens on NGINX_PORT (8080) and routes to DEFAULT_APP_PORT (3000).
 * In standalone deployments (Cloud Run, Heroku, Render, local Docker), Node listens directly on process.env.PORT.
 */
export function resolvePort(env: NodeJS.ProcessEnv = process.env): number {
  return isAiStudioProxy(env) || env.NGINX_PORT ? Number(env.DEFAULT_APP_PORT || 3000) : (Number(env.PORT) || 3000);
}
