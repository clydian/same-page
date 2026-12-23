import { z } from "zod";
// The public barrel also initializes Lit (HTMLElement is absent in workerd).
// Use the pinned SDK’s generated schemas until it exports a DOM-free entry.
import { BASIC_COMPONENTS } from "../../node_modules/@a2ui/web_core/src/catalogs/basic/v1/components/basic_components.js";

const identifier = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
  .refine((s) => !(s in Object.prototype) && s !== "prototype");
const scalar = z.union([
  z.string().max(1000),
  z.boolean(),
  z.number().finite(),
  z.array(z.string().max(120)).max(20),
]);
const names = BASIC_COMPONENTS.map((c) => c.name);
export const surfaceInput = z.strictObject({
  components: z
    .array(z.looseObject({ id: identifier, component: z.enum(names) }))
    .min(1)
    .max(48),
  dataModel: z.record(identifier, scalar).optional(),
});
export type Surface = z.infer<typeof surfaceInput>;
export const icons = ["check", "info", "play", "pause", "refresh", "help", "favorite"] as const;
export const media = { Image: "fourBeats", Video: "countFour", AudioPlayer: "A440" } as const;

// Narrow the published v1 schemas to local, typed fields and a bounded tree.
// No templates, function calls, arbitrary URLs, shared subtrees or external events.
export function validSurface({ components, dataModel = {} }: Surface) {
  if (JSON.stringify([components, dataModel]).length > 12000) return false;
  const children = new Map<string, string[]>();
  function safe(value: unknown, depth = 0): boolean {
    if (depth > 6) return false;
    if (!value || typeof value !== "object") return true;
    if (Array.isArray(value)) return value.every((item) => safe(item, depth + 1));
    return Object.entries(value).every(([k, v]) =>
      k === "@path"
        ? typeof v === "string" &&
          v.startsWith("/") &&
          Object.hasOwn(dataModel, v.slice(1)) &&
          Object.keys(value).length === 1
        : !["call", "path", "catalogId"].includes(k) && identifier.safeParse(k).success && safe(v, depth + 1),
    );
  }
  for (const { id, component, ...props } of components) {
    const api = BASIC_COMPONENTS.find((c) => c.name === component);
    if (!api || children.has(id) || !safe(props) || !api.schema.safeParse(props).success) return false;
    if (Object.hasOwn(media, component) && props.url !== media[component as keyof typeof media]) return false;
    if (props.posterUrl !== undefined || props.variant === "obscured") return false;
    if (component === "Icon" && !icons.some((name) => name === props.name)) return false;
    if (
      component === "Button" &&
      !z
        .object({
          event: z.strictObject({
            name: z.literal("draft"),
            context: z.record(identifier, z.unknown()).refine((v) => Object.keys(v).length > 0),
          }),
        })
        .safeParse(props.action).success
    )
      return false;
    if (component === "DateTimeInput" && !props.enableDate && !props.enableTime) return false;
    if (
      component === "Slider" &&
      (Number(props.max) <= Number(props.min ?? 0) || Number(props.steps ?? 1) > 1000)
    )
      return false;
    for (const [key, v] of Object.entries(props)) {
      if (key === "value" && (!v || typeof v !== "object")) return false;
      if (v && typeof v === "object" && "@path" in v) {
        const field = dataModel[String(v["@path"]).slice(1)];
        if (
          key === "value" && component === "ChoicePicker"
            ? !Array.isArray(field)
            : typeof field !==
              (key === "value" && component === "CheckBox"
                ? "boolean"
                : key === "value" && component === "Slider"
                  ? "number"
                  : "string")
        )
          return false;
      }
    }
    if (props.children && !Array.isArray(props.children)) return false;
    const refs =
      props.children ??
      (props.tabs as { child: string }[] | undefined)?.map((t) => t.child) ??
      (props.child ? [props.child] : props.trigger ? [props.trigger, props.content] : []);
    if ((props.children || props.tabs) && !(refs as string[]).length) return false;
    children.set(id, refs as string[]);
  }
  function visit(id: string, depth: number): boolean {
    const refs = children.get(id);
    if (!refs || depth > 9) return false;
    children.delete(id);
    return refs.every((ref) => visit(ref, depth + 1));
  }
  return visit("root", 0) && !children.size;
}
export const surface = surfaceInput.refine(validSurface);
export const surfaces = z.array(surface).max(4).optional();
