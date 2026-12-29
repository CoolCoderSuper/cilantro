// Describing what a command takes, and explaining what's wrong with what it was given.
import { z } from "zod";

type Schema = Record<string, any>;

/** The arguments as JSON Schema, without the parts that only add length. */
export function schemaOf(args: z.ZodType): Schema {
  const { $schema: _, ...schema } = shorter(z.toJSONSchema(args, { io: "input" }));
  return schema;
}
function shorter(x: any): any {
  if (Array.isArray(x)) return x.map(shorter);
  if (x === null || typeof x !== "object") return x;
  const { anyOf, ...rest }: Schema = x;
  // Null works for anything that can be left out, so there's no need to say so.
  if (Array.isArray(rest.type)) {
    const types = rest.type.filter((t: string) => t !== "null");
    rest.type = types.length === 1 ? types[0] : types;
  }
  // The largest and smallest whole numbers aren't worth a mention.
  if (rest.minimum === Number.MIN_SAFE_INTEGER) delete rest.minimum;
  if (rest.maximum === Number.MAX_SAFE_INTEGER) delete rest.maximum;
  const out = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, shorter(v)]));
  if (!anyOf) return out;
  const choices: Schema[] = anyOf.map(shorter).filter((c: Schema) => c.type !== "null");
  if (choices.length === 1) return { ...choices[0], ...out };
  const simple = choices.every((c) => Object.keys(c).join() === "type");
  return simple ? { type: choices.map((c) => c.type), ...out } : { anyOf: choices, ...out };
}

/** What's wrong with the arguments, and what they could have been. */
export function problems(args: z.ZodType, error: z.ZodError) {
  const said = error.issues.map((i) => {
    const where = i.path.join(".");
    if (i.code !== "unrecognized_keys") return where ? `${where}: ${i.message}` : i.message;
    const known = Object.keys(inside(schemaOf(args), i.path)?.properties ?? {});
    const instead = known.length ? `It can take ${known.join(", ")}` : "It takes no arguments";
    return `there is no ${i.keys.join(" or ")}${where && ` in ${where}`}. ${instead}`;
  });
  return said.join(". ");
}
/** The part of a schema that describes what's at a path such as items.0. */
const inside = (schema: Schema | undefined, path: PropertyKey[]) =>
  path.reduce((s, key) => (typeof key === "number" ? s?.items : s?.properties?.[key]), schema);
