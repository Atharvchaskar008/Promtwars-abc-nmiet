import helmet from 'helmet';

/**
 * Security headers: strict CSP (no inline scripts), clickjacking protection, and a
 * cross-origin opener policy that still lets the Firebase sign-in popup report back.
 * Images and the connect-guide videos may load from Cloudinary; scripts never can.
 * @param {{ firebase: { authDomain: string } | null }} config
 * @returns {import('express').RequestHandler}
 */
export function securityHeaders(config) {
  const frameSources = ['https://accounts.google.com'];
  if (config.firebase?.authDomain) frameSources.push(`https://${config.firebase.authDomain}`);
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://www.gstatic.com', 'https://apis.google.com'],
        connectSrc: [
          "'self'",
          'https://identitytoolkit.googleapis.com',
          'https://securetoken.googleapis.com',
          'https://www.googleapis.com',
        ],
        frameSrc: frameSources,
        imgSrc: [
          "'self'",
          'data:',
          'https://lh3.googleusercontent.com',
          'https://res.cloudinary.com',
        ],
        mediaSrc: ["'self'", 'https://res.cloudinary.com'],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'no-referrer' },
  });
}
