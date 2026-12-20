import { type ComponentType, useLayoutEffect, useState } from "react";
import { z } from "zod";
import { Catalog, MessageProcessor } from "@a2ui/web_core";
import { ColumnApi, TextApi } from "@a2ui/web_core/catalogs/basic/v1";
import { A2uiSurface, createComponentImplementation } from "@a2ui/react";

type Layout = { headline: string; explanation: string; blocks: string[] };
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
      processor.processMessages([
        {
          version: "1.0",
          updateComponents: {
            surfaceId,
            components: [
              { id: "root", component: "Column", children: ["title", "body", ...answer.blocks.slice(1)] },
              { id: "title", component: "Text", variant: "caption", text: answer.headline },
              { id: "body", component: "Text", text: answer.explanation },
              ...answer.blocks.slice(1).map((name) => ({ id: name, component: name })),
            ],
          },
        },
      ]);
    }, [processor, answer]);
    return <A2uiSurface surface={processor.model.surfacesMap.get(surfaceId)!} />;
  };
}
