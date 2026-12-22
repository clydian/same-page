import { type ComponentType, useLayoutEffect, useState } from "react";
import { z } from "zod";
import { Catalog, MessageProcessor } from "@a2ui/web_core";
import { ColumnApi, TextApi } from "@a2ui/web_core/catalogs/basic/v1";
import { A2uiSurface, createComponentImplementation } from "@a2ui/react";

type Layout = { blocks: Array<{ type: string; text?: string }> };
export default function renderer(widgets: Record<string, ComponentType>) {
  const column = createComponentImplementation(ColumnApi, ({ props, buildChild }) => (
    <div className="sa-stack">
      {props.children.map((child) => {
        const id = typeof child === "string" ? child : child.id;
        return <div key={id}>{buildChild(id)}</div>;
      })}
    </div>
  ));
  // Use plain React text, with no markdown, links, action handlers or expressions.
  const text = createComponentImplementation(TextApi, ({ props }) =>
    props.variant === "caption" ? <h2>{props.text}</h2> : <p>{props.text}</p>,
  );
  const leaves = Object.entries(widgets).map(([name, View]) =>
    createComponentImplementation({ name, schema: z.object({}) }, () => <View />),
  );
  const catalog = new Catalog("urn:samepage:score-assistant:1", "1.0", [column, text, ...leaves], []);
  const surfaceId = "lesson";
  return function Lesson({ answer }: { answer: Layout }) {
    const [processor] = useState(() => {
      const p = new MessageProcessor([catalog]);
      p.processMessages([{ version: "1.0", createSurface: { surfaceId, catalogId: catalog.id } }]);
      return p;
    });
    useLayoutEffect(() => {
      const components = answer.blocks.map((block, index) => {
        const id = "block" + index;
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
            ],
          },
        },
      ]);
    }, [processor, answer]);
    return <A2uiSurface surface={processor.model.surfacesMap.get(surfaceId)!} />;
  };
}
