import { editorText } from "@/i18n";
import { z } from "zod";

const nameSchema = z.string().trim().min(1).max(200);
const participantSchema = z
  .strictObject({ name: nameSchema.optional(), email: z.email().max(320).optional() })
  .refine((value) => Boolean(value.name || value.email));
declare const nativeCallUrl: ((value: string) => boolean) | undefined;
export const callUrlSchema = z
  .string()
  .max(2000)
  .refine((value) => {
    if (typeof nativeCallUrl === "function") return nativeCallUrl(value);
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }, editorText("Укажите HTTPS-ссылку без логина и пароля."));
export const eventDetailsSchema = z.strictObject({
  description: z.string().max(16_000).optional(),
  transparency: z.enum(["OPAQUE", "TRANSPARENT"]).optional(),
  location: z.string().trim().max(1000).optional(),
  callUrl: callUrlSchema.optional(),
  participants: z.array(participantSchema).max(100).optional(),
});
export type EventDetails = z.infer<typeof eventDetailsSchema>;

/** External strings remain text; invalid optional fields cannot hide an event. */
export function normalizeEventDetails(raw: unknown): EventDetails | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const description = typeof value.description === "string" ? value.description.slice(0, 16_000) : "";
  const transparency =
    value.transparency === "OPAQUE" || value.transparency === "TRANSPARENT" ? value.transparency : undefined;
  const location = typeof value.location === "string" ? value.location.trim().slice(0, 1000) : "";
  const callUrl = callUrlSchema.safeParse(value.callUrl).data;
  const participants = Array.isArray(value.participants)
    ? value.participants.slice(0, 100).flatMap((person) => {
        if (!person || typeof person !== "object") return [];
        const name = typeof person.name === "string" ? person.name.trim().slice(0, 200) || undefined : undefined;
        const email = z.email().max(320).safeParse(person.email).data;
        return name || email ? [{ ...(name ? { name } : {}), ...(email ? { email } : {}) }] : [];
      })
    : [];
  return description || transparency || location || callUrl || participants.length
    ? {
        ...(description ? { description } : {}),
        ...(transparency ? { transparency } : {}),
        ...(location ? { location } : {}),
        ...(callUrl ? { callUrl } : {}),
        ...(participants.length ? { participants } : {}),
      }
    : undefined;
}
export function participantsText(value: EventDetails["participants"]) {
  return (
    value
      ?.map((person) =>
        person.name && person.email ? `${person.name} <${person.email}>` : (person.name ?? person.email),
      )
      .join("\n") ?? ""
  );
}
export function participantsFromText(text: string): NonNullable<EventDetails["participants"]> {
  return text
    .split("\n")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      const match = value.match(/^(.*?)\s*<([^<>]+)>$/);
      if (match) return { ...(match[1].trim() ? { name: match[1].trim() } : {}), email: match[2].trim() };
      return z.email().safeParse(value).success ? { email: value } : { name: value };
    });
}
