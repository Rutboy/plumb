import { calendarTimeOffset } from "./timezone";
import { z } from "zod";
export const timeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)$/.test(value)) return false;
    try {
      calendarTimeOffset(value);
      return true;
    } catch {
      return false;
    }
  }, "Некорректная временная зона");
