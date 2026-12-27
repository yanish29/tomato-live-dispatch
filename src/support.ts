import OpenAI from "openai";
import { pool, type Actor } from "./db.js";
import { snapshot, type Snapshot } from "./orders.js";
// Small multinomial naive Bayes classifier. The model only selects read tools.
const examples = {
  delay:
    "why is my order late delayed delay taking so long slow what is the reason for my delay why still waiting overdue stuck running late",
  tracking:
    "where is my order track rider driver location when will it arrive eta status delivery update how far away is my food show my order time",
};
const words = (s: string) => s.toLowerCase().match(/[a-z]+/g) || [];
const vocab = new Set(words(Object.values(examples).join(" ")));
function classify(question: string) {
  const tokens = words(question).filter((w) => vocab.has(w));
  const score = (label: keyof typeof examples) => {
    const training = words(examples[label]);
    return tokens.reduce(
      (sum, w) =>
        sum +
        Math.log(
          (1 + training.filter((t) => t === w).length) /
            (training.length + vocab.size),
        ),
      0,
    );
  };
  return score("delay") > score("tracking") ? "delay" : "tracking";
}
function diagnose(o: Snapshot) {
  if (["DELIVERED", "CANCELLED"].includes(o.status))
    return ["CLOSED", "The order is closed."];
  if (!o.paid) return ["PAYMENT_PENDING", "Payment is pending."];
  if (o.status === "PLACED")
    return ["RESTAURANT_PENDING", "Restaurant acceptance is pending."];
  if (o.status === "ACCEPTED")
    return ["PREPARATION", "The restaurant has not marked it ready."];
  if (!o.rider_id) return ["DISPATCH", "Waiting for a rider to accept."];
  if (!o.rider_online)
    return ["STALE_LOCATION", "The rider location is stale."];
  if (o.status === "READY")
    return ["PICKUP_PENDING", "The rider has not confirmed pickup."];
  return ["IN_TRANSIT", "The rider has picked up the order."];
}

const model = process.env.OPENAI_API_KEY
  ? new OpenAI({ timeout: 3500, maxRetries: 0 })
  : null;
const tools = ["track_order", "explain_delay"] as const;
async function select(question: string) {
  if (model) {
    try {
      const completion = await model.chat.completions.create({
        model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
        messages: [
          {
            role: "system",
            content:
              "Choose the read tool for the customer question. Use explain_delay for any lateness question.",
          },
          { role: "user", content: question },
        ],
        tools: tools.map((name) => ({
          type: "function",
          function: {
            name,
            strict: true,
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          },
        })),
        tool_choice: "required",
        parallel_tool_calls: false,
      });
      const call = completion.choices[0]?.message.tool_calls?.[0];
      if (
        call?.type === "function" &&
        tools.includes(call.function.name as (typeof tools)[number])
      )
        return call.function.name as (typeof tools)[number];
    } catch {
      console.warn("Support model unavailable, using local classifier");
    }
  }
  return classify(question) === "delay" ? "explain_delay" : "track_order";
}
export async function ask(user: Actor, id: string, question: string) {
  // IDs and access control stay outside the model. Render only validated tool data.
  const current = await snapshot(id, user);
  const read = () => (model ? snapshot(id, user) : Promise.resolve(current));
  const lookup = {
    track_order: async () => ({
      o: await read(),
      expired: 0,
      prep: 0,
      waiting: 0,
    }),
    explain_delay: async () => {
      const o = await read();
      const {
        rows: [{ expired, prep, waiting }],
      } = await pool.query<{
        expired: number;
        prep: number | null;
        waiting: number | null;
      }>(
        `
 SELECT count(*) FILTER(WHERE kind='OFFER_EXPIRED')::int expired,
 floor(extract(epoch FROM (min(at) FILTER(WHERE kind='READY')-min(at) FILTER(WHERE kind='ACCEPTED')))/60)::int prep,
 floor(extract(epoch FROM (min(at) FILTER(WHERE kind='ASSIGNED')-min(at) FILTER(WHERE kind='READY')))/60)::int waiting
 FROM events WHERE order_id=$1`,
        [id],
      );
      return { o, expired, prep: prep ?? 0, waiting: waiting ?? 0 };
    },
  };
  const tool = await select(question);
  const data = await lookup[tool]();
  const { o, expired } = data;
  const [reason, detail] = diagnose(o);
  const late =
    o.eta_seconds !== null &&
    o.status !== "DELIVERED" &&
    Date.now() + o.eta_seconds * 1000 > o.created.getTime() + 30 * 60000;
  const timing =
    o.eta_seconds === null || o.status === "DELIVERED"
      ? ""
      : " Estimated remaining time is " +
        Math.ceil(o.eta_seconds / 60) +
        " min.";
  const location = o.location
    ? " Last reported rider coordinates are " +
      o.location.lat +
      ", " +
      o.location.lng +
      "."
    : "";
  const delay =
    tool === "explain_delay"
      ? late
        ? " The estimate exceeds the 30 minute target."
        : " I cannot confirm a delay."
      : "";
  let history = expired
    ? ` ${expired} rider offer${expired === 1 ? "" : "s"} expired.`
    : "";
  let delayReason = reason;
  if (data.prep > 12) {
    history +=
      " Preparation took " +
      data.prep +
      " minutes against a 12 minute estimate.";
    delayReason = "LONG_PREPARATION";
  }
  if (data.waiting > 5) {
    history += " Rider assignment took " + data.waiting + " minutes.";
    delayReason = "DISPATCH_WAIT";
  }
  if (expired) delayReason = "OFFER_TIMEOUT";
  return {
    tool,
    order_id: id,
    status: o.status,
    eta_seconds: o.eta_seconds,
    delay_reason: delayReason,
    answer:
      "Order status is " +
      o.status +
      ". " +
      detail +
      history +
      delay +
      location +
      timing,
  };
}
