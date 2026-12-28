import { z } from 'zod';
import { epochMsSchema, idSchema } from './common';

/** Language of the content (rooms, sessions, Boards) and of the mail. */
export const demoLanguageSchema = z.enum(['nl', 'en']);
export type DemoLanguageDto = z.infer<typeof demoLanguageSchema>;

/** Where to mail the demo link; without it staff copies the link. */
const demoEmailSchema = z.string().trim().min(3).max(254).nullish();

/** POST /api/v1/platform/demos */
export const createDemoRequestSchema = z.object({
  customer: z.string().trim().min(1).max(80),
  email: demoEmailSchema,
  language: demoLanguageSchema.default('nl'),
});

/** POST /api/v1/platform/demos/:demoId/link — a new link; the previous one stops working. */
export const renewDemoLinkRequestSchema = z.object({ email: demoEmailSchema });

export const platformDemoSchema = z.object({
  id: idSchema,
  eventId: idSchema,
  /** Null: started by a visitor (self-service). */
  customer: z.string().nullable(),
  customerEmail: z.string().nullable(),
  language: demoLanguageSchema,
  createdAt: epochMsSchema,
  createdBy: z.string(),
  expiresAt: epochMsSchema,
  lastOpenedAt: epochMsSchema.nullable(),
});
export type PlatformDemo = z.infer<typeof platformDemoSchema>;

/** GET /api/v1/platform/demos */
export const platformDemosResponseSchema = z.object({ demos: z.array(platformDemoSchema) });
export type PlatformDemosResponse = z.infer<typeof platformDemosResponseSchema>;

/** The link secret is returned once. */
export const createDemoResponseSchema = z.object({ demo: platformDemoSchema, token: z.string() });
export type CreateDemoResponse = z.infer<typeof createDemoResponseSchema>;

/** POST /api/v1/platform/demos/:demoId/extend */
export const extendDemoResponseSchema = z.object({ demo: platformDemoSchema });
export type ExtendDemoResponse = z.infer<typeof extendDemoResponseSchema>;

/** POST /api/v1/demos (self-service); answers like opening a link. */
export const startDemoRequestSchema = z.object({ language: demoLanguageSchema.default('en') });

/** POST /api/v1/demos/open — the secret moves into the scoped HttpOnly role cookie. */
export const openDemoRequestSchema = z.object({ token: z.string().min(20).max(200) });
export const openDemoResponseSchema = z.object({ eventId: idSchema });
export type OpenDemoResponse = z.infer<typeof openDemoResponseSchema>;

/** GET /api/v1/demos/:eventId, POST /api/v1/demos/:eventId/restart */
export const demoStateSchema = z.object({
  eventId: idSchema,
  name: z.string(),
  customer: z.string().nullable(),
  language: demoLanguageSchema,
  expiresAt: epochMsSchema,
  dayStartsAt: epochMsSchema,
  dayEndsAt: epochMsSchema,
  timeZone: z.string(),
  /** The Show the Operator and Master links open. */
  mainShowId: idSchema,
  /** Boards to look at, each with its read-only share secret (`/b/{token}`). */
  boards: z.array(z.object({ key: z.string(), name: z.string(), token: z.string() })),
});
export type DemoState = z.infer<typeof demoStateSchema>;

/** POST /api/v1/demos/:eventId/own-event — a new Event from the demo as it is now. */
export const ownEventRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  startsAt: epochMsSchema,
  timeZone: z.string().min(1).max(64),
});
export type OwnEventRequest = z.infer<typeof ownEventRequestSchema>;
