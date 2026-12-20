import { z } from "zod";
import { dateKeySchema } from "@/lib/date";
import { timeZoneSchema } from "@/lib/calendar/validation";
import { taskRecurrenceSchema } from "@/lib/tasks/recurrence";
import { eventDetailsSchema } from "@/lib/calendar/event-details";

export const wallTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const meetingTimeSchema = z
  .object({
    date: dateKeySchema,
    startTime: wallTimeSchema,
    endDate: dateKeySchema,
    endTime: wallTimeSchema,
    timeZone: timeZoneSchema,
    allDay: z.boolean().optional(),
  })
  .strict();
export const meetingCreateSchema = meetingTimeSchema
  .extend({
    recurrence: taskRecurrenceSchema.nullable().optional(),
    calendarId: z.guid().optional(),
    details: eventDetailsSchema.optional(),
    requestId: z.uuid(),
    title: z.string().trim().min(1).max(200),
  })
  .strict();
export type MeetingTime = z.infer<typeof meetingTimeSchema>;
