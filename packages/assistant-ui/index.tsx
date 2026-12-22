import { type ComponentType, useLayoutEffect, useState } from "react";
import { z } from "zod";
import { Catalog, MessageProcessor } from "@a2ui/web_core";
import {
  ColumnApi,
  TextApi,
  A2uiCard,
  A2uiTabs,
  A2uiCheckBox,
  A2uiSlider,
} from "@a2ui/web_core/catalogs/basic/v1";
import { A2uiSurface, createComponentImplementation } from "@a2ui/react";

type Layout = { blocks: Array<{ type: string; text?: string; steps?: string[] }> };
export default function renderer(
  widgets: Record<string, ComponentType>,
  Prose: ComponentType<{ text: string; heading?: boolean }>,
) {
  const column = createComponentImplementation(ColumnApi, ({ props, buildChild }) => (
    <div className="sa-stack">
      {props.children.map((child) => {
        const id = typeof child === "string" ? child : child.id;
        return <div key={id}>{buildChild(id)}</div>;
      })}
    </div>
  ));

  const text = createComponentImplementation(TextApi, ({ props }) => (
    <Prose text={props.text} heading={props.variant === "caption"} />
  ));
  const leaves = Object.entries(widgets).map(([name, View]) =>
    createComponentImplementation({ name, schema: z.object({}) }, () => <View />),
  );
  const catalog = new Catalog(
    "urn:samepage:score-assistant:1",
    "1.0",
    [column, text, A2uiCard, A2uiTabs, A2uiCheckBox, A2uiSlider, ...leaves],
    [],
  );
  const surfaceId = "lesson";
  return function Lesson({
    answer,
    labels,
  }: {
    answer: Layout;
    labels: { steps: string; rating: string; defaults: string[] };
  }) {
    const [processor] = useState(() => {
      const p = new MessageProcessor([catalog]);
      p.processMessages([{ version: "1.0", createSurface: { surfaceId, catalogId: catalog.id } }]);
      return p;
    });
    useLayoutEffect(() => {
      // Only the reader creates component ids and data bindings. No actions or URLs.
      const plan = answer.blocks.find((b) => b.type === "Tabs");
      const steps = plan?.steps?.length ? plan.steps : labels.defaults;
      const checks = steps.map((label, i) => ({
        id: "step" + i,
        component: "CheckBox",
        label,
        value: { "@path": "/step" + i },
      }));
      const components = answer.blocks.map((block, index) => {
        const id = "block" + index;
        if (block.type === "Tabs") return { id, component: "Card", child: "exercise" };
        return block.text !== undefined
          ? {
              id,
              component: "Text",
              ...(block.type === "Heading" ? { variant: "caption" } : {}),
              text: block.text,
            }
          : { id, component: block.type };
      });
      processor.processMessages([
        {
          version: "1.0",
          updateComponents: {
            surfaceId,
            components: [
              { id: "root", component: "Column", children: components.map((c) => c.id) },
              ...components,
              ...(plan
                ? [
                    {
                      id: "exercise",
                      component: "Tabs",
                      tabs: [
                        { title: labels.steps, child: "list" },
                        { title: labels.rating, child: "rating" },
                      ],
                    },
                    { id: "list", component: "Column", children: checks.map((c) => c.id) },
                    ...checks,
                    {
                      id: "rating",
                      component: "Slider",
                      label: labels.rating,
                      min: 1,
                      max: 5,
                      steps: 4,
                      value: { "@path": "/rating" },
                    },
                  ]
                : []),
            ],
          },
        },
        {
          version: "1.0",
          updateDataModel: {
            surfaceId,
            path: "/",
            value: { rating: 3, ...Object.fromEntries(checks.map((c) => [c.id, false])) },
          },
        },
      ]);
    }, [processor, answer, labels]);
    return <A2uiSurface surface={processor.model.surfacesMap.get(surfaceId)!} />;
  };
}
