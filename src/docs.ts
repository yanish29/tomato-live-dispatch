import { z } from "zod";
const text = z.string(),
  num = z.number();
const pair = z.object({ id: text, token: text });
const order = z.object({
  id: text,
  status: text,
  total: num,
  paid: z.boolean(),
  customer_id: text,
  restaurant_id: text,
  rider_id: text.nullable(),
  batch_id: text.nullable(),
  stop_number: num.nullable(),
  lat: num,
  lng: num,
  created: text,
  updated: text,
  ready_at: text.nullable(),
  eta_seconds: num.nullable(),
  rider_online: z.boolean(),
  location: z.object({ lat: num, lng: num, seen: num }).nullable(),
});
const responsesByPath: Record<string, z.ZodType> = {
  "/eval/actors": z.object({
    customers: pair.array(),
    restaurants: pair.array(),
    riders: pair.extend({ capacity: num }).array(),
  }),
  "/riders/:id/offers": z.object({
    offers: z.object({ offer_id: text, order_id: text, expires: text }).array(),
  }),
  "/riders/:id/location": z.object({ ok: z.boolean() }),
  "/payments/webhook": z.object({ received: z.boolean() }),
  "/support/ask": z.object({
    tool: text,
    order_id: text,
    status: text,
    answer: text,
    delay_reason: text,
    eta_seconds: num.nullable(),
  }),
  "/admin/dispatch": z.object({
    unassigned: num,
    offered: num,
    surge_jobs: num,
    active: num,
    delivered: num,
    batches: num,
    overloaded_riders: num,
    p95_first_offer_ms: num.nullable(),
  }),
};
export function responses(path: string, status: number) {
  const stream = path.endsWith("/track") || path === "/admin/live";
  return {
    [status]: {
      description: stream
        ? "Each data field is a complete snapshot"
        : "Success",
      content: {
        [stream ? "text/event-stream" : "application/json"]: {
          schema: z.toJSONSchema(
            stream ? text : responsesByPath[path] || order,
          ),
        },
      },
    },
    default: {
      description: "Request rejected",
      content: {
        "application/json": {
          schema: z.toJSONSchema(
            z.object({
              error: z.object({
                code: text,
                issues: z.array(z.unknown()).optional(),
              }),
            }),
          ),
          example: { error: { code: "FORBIDDEN" } },
        },
      },
    },
  };
}
