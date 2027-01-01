import { cors } from 'hono/cors';
import { originsForStage } from '../utils/allowed-origins';

export const corsMiddleware = cors({
  origin: (origin, _c) => {
    // Allow localhost for development
    if (process.env.NODE_ENV === 'development') {
      return origin?.startsWith('http://localhost') ||
        origin?.startsWith('http://127.0.0.1')
        ? origin
        : null;
    }

    // Staging and Production origins
    const allowedOrigins = [
      // Production domains
      'https://vblrefund.com',
      'https://www.vblrefund.com',
      'https://admin.vblrefund.com',
      'https://vbl.atlaes.de',
      'https://atlaes.de',
      // CompanyPension brand domain of the VBL app
      'https://companypension.de',
      'https://www.companypension.de',
      // Germany Pension Refund site (public lead capture, POST /api/leads)
      'https://www.germanypensionrefund.com',
      'https://germanypensionrefund.com',
      'https://de.germanypensionrefund.com',
      // GPR app (apps/gpr, resources/web) — sign-in, account, payout
      'https://gpr.atlaes.de',
      'https://staging.gpr.atlaes.de',
      // Staging domains
      'https://staging.vbl.atlaes.de',
      'https://staging.atlaes.de',
      'https://staging.api.atlaes.de',
      // Admin portal
      'https://admin.atlaes.de',
      'https://staging.admin.atlaes.de',
      // Local development - allow localhost for testing with staging API
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002',
      'http://localhost:3003',
      'http://127.0.0.1:3000',
    ];

    // Production answers only APP_ORIGINS (utils/allowed-origins.ts).
    return originsForStage(allowedOrigins).includes(origin || '')
      ? origin
      : null;
  },
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  // Read by the pack preview of the claim page.
  exposeHeaders: ['X-Pack-Warnings'],
  credentials: true,
  maxAge: 86400, // 24 hours
});
