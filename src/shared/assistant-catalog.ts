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
export const media = { Image: "selection", Video: "localVideo", AudioPlayer: "scoreAudio" } as const;

const draftAction = z.strictObject({
  event: z.strictObject({
    name: z.literal("draft"),
    context: z.record(identifier, z.unknown()).refine((v) => Object.keys(v).length > 0),
  }),
});

// Narrow the published v1 schemas to local, typed fields and a bounded tree.
// No templates, function calls, arbitrary URLs, shared subtrees or external events.
export function surfaceIssue({ components, dataModel = {} }: Surface) {
  let index = -1;
  const issue = (code: "budget" | "tree" | "binding" | "schema" | "media" | "action", field?: string) => ({
    code,
    index: index < 0 ? undefined : index,
    field,
  });
  if (JSON.stringify([components, dataModel]).length > 12000) return issue("budget");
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
    index++;
    if (children.has(id)) return issue("tree", "id");
    if (!safe(props)) return issue("binding");
    if (Object.hasOwn(media, component) && props.url !== media[component as keyof typeof media])
      return issue("media", "url");
    const api = BASIC_COMPONENTS.find((c) => c.name === component);
    const parsed = api?.schema.safeParse(props);
    if (!parsed?.success) {
      // Never echo arbitrary keys, ids, values or provider error messages.
      const field = parsed?.error.issues[0]?.path[0];
      return issue(
        "schema",
        typeof field === "string" &&
          [
            "child",
            "children",
            "tabs",
            "label",
            "value",
            "text",
            "action",
            "options",
            "name",
            "trigger",
            "content",
          ].includes(field)
          ? field
          : undefined,
      );
    }
    if (props.posterUrl !== undefined || props.variant === "obscured") return issue("schema");
    if (component === "Icon" && !icons.some((name) => name === props.name)) return issue("schema");
    if (component === "Button" && !draftAction.safeParse(props.action).success)
      return issue("action", "action");
    if (component === "DateTimeInput" && !props.enableDate && !props.enableTime) return issue("schema");
    if (
      component === "Slider" &&
      (Number(props.max) <= Number(props.min ?? 0) || Number(props.steps ?? 1) > 1000)
    )
      return issue("schema");
    for (const [key, v] of Object.entries(props)) {
      if (key === "value" && (!v || typeof v !== "object")) return issue("binding", "value");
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
          return issue("binding");
      }
    }
    if (props.children && !Array.isArray(props.children)) return issue("schema");
    const refs =
      props.children ??
      (props.tabs as { child: string }[] | undefined)?.map((t) => t.child) ??
      (props.child ? [props.child] : props.trigger ? [props.trigger, props.content] : []);
    if ((props.children || props.tabs) && !(refs as string[]).length) return issue("tree");
    children.set(id, refs as string[]);
  }
  function visit(id: string, depth: number): boolean {
    const refs = children.get(id);
    if (!refs || depth > 9) return false;
    children.delete(id);
    return refs.every((ref) => visit(ref, depth + 1));
  }
  index = -1;
  if (!visit("root", 0) || children.size) return issue("tree");
}
export const surface = surfaceInput.refine((value) => !surfaceIssue(value));
export const surfaces = z.array(surface).max(4).optional();
