import "dotenv/config";
import { z } from "zod";
const envSchema = z.object({
    DATABASE_URL: z
        .string()
        .min(1)
        .default("postgresql://radar:radar_secret@localhost:5432/radar_milhas?schema=public"),
    PORT: z.coerce.number().int().positive().default(3100),
    HOST: z.string().default("0.0.0.0"),
    SCAN_INTERVAL_MINUTES: z.coerce.number().int().positive().default(30),
    VERIFY_INTERVAL_MINUTES: z.coerce.number().int().positive().default(30),
    DETECT_INTERVAL_MINUTES: z.coerce.number().int().positive().default(15),
    PUBLISH_INTERVAL_SECONDS: z.coerce.number().int().positive().default(480),
    MAX_DAILY_ALERTS: z.coerce.number().int().positive().default(120),
    ALERT_COOLDOWN_HOURS: z.coerce.number().int().positive().default(24),
    HISTORY_LOOKBACK_DAYS: z.coerce.number().int().positive().default(30),
    HORIZON_MONTHS: z.coerce.number().int().positive().default(5),
    PLAYWRIGHT_HEADLESS: z
        .string()
        .optional()
        .transform((v) => v !== "false"),
    ENABLE_HEADLESS_SCANNER: z
        .string()
        .optional()
        .transform((v) => v !== "false"),
    RESIDENTIAL_PROXY_URL: z.string().optional().default(""),
    RESIDENTIAL_PROXY_MODE: z.enum(["off", "fallback", "always"]).default("fallback"),
    BROWSER_PROFILES_DIR: z.string().default("./.browser-profiles"),
    ARTIFACTS_DIR: z.string().default("./.artifacts"),
    WHATSAPP_WEBHOOK_URL: z.string().optional().default(""),
    WHATSAPP_WEBHOOK_TOKEN: z.string().optional().default(""),
    EMIT_LINK_URL: z.string().default("emitir.centraldevoos.com"),
    SUPPORT_NOTE: z.string().default("Consulte nosso suporte para saber"),
    RADAR_ADMIN_TOKEN: z.string().optional().default(""),
});
export const env = envSchema.parse(process.env);
//# sourceMappingURL=env.js.map