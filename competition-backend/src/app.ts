import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import pinoHttp from "pino-http";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { eventRoutes } from "./routes/eventRoutes.js";
import { roomRoutes } from "./routes/roomRoutes.js";
import { discoverRoutes } from "./routes/discoverRoutes.js";
import { adminRoutes } from "./routes/adminRoutes.js";
import { authRoutes } from "./routes/authRoutes.js";
import { healthRoutes } from "./routes/healthRoutes.js";
import { avatarRoutes } from "./routes/avatarRoutes.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import {
  authRateLimiter,
  avatarRateLimiter,
  discoverRateLimiter,
} from "./middleware/rateLimit.js";

export function createApp() {
  const app = express();

  // Required for express-rate-limit (and any other req.ip use) to see the
  // real client IP instead of the reverse proxy's when TRUST_PROXY=true.
  if (env.TRUST_PROXY) {
    app.set("trust proxy", 1);
  }

  app.use(
    helmet({
      // Local development serves the browser UI on :5173 and the API on :4000.
      // Allow browser image/video/font resources to be loaded across those
      // origins when users access the backend port directly.
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );
  app.use(compression());
  app.use(
    cors({
      origin: env.corsOrigins,
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "256kb" }));
  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === "/health" },
    }),
  );

  app.use("/uploads", express.static(env.LOCAL_UPLOAD_DIR));
  app.use("/health", healthRoutes);
  app.use("/api/events", eventRoutes);
  // Nested under the same /api/events/:eventId prefix as eventRoutes -
  // browsing/creating/joining rooms for a specific event.
  app.use("/api/events/:eventId/rooms", roomRoutes);
  // Location-based room discovery ("near you" radius search, or "choose a
  // region" by country/city) - surfaced inline inside the Events page, see
  // frontend src/components/NearbyRoomsPanel.tsx. Rate-limited since it's a
  // public, unauthenticated endpoint that accepts a raw lat/lng.
  app.use("/api/discover", discoverRateLimiter, discoverRoutes);
  // Mounted before the protected /api/admin routes so register/login never
  // hit the admin-session middleware defined in adminRoutes. Rate-limited
  // since this is the endpoint most worth brute-forcing.
  app.use("/api/admin/auth", authRateLimiter, authRoutes);
  app.use("/api/admin", adminRoutes);
  // Signed Cloudinary upload/delete for player avatar photos - see
  // routes/avatarRoutes.ts and services/avatarService.ts.
  app.use("/api/avatars", avatarRateLimiter, avatarRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
