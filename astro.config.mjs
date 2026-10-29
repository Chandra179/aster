// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: 'https://aster.chan179.com',
  // Astro adds script-src / style-src hashes for its inline scripts in a <meta> tag; the rest is set here.
  // frame-ancestors cannot be set from a meta tag, so public/_headers carries it.
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' https://*.googleusercontent.com data:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ],
    },
  },
  vite: {
    plugins: [tailwindcss()],
  },
});
