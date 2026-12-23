import { type ComponentType, useLayoutEffect, useState } from "react";
import { Catalog, MessageProcessor, type SurfaceModel } from "@a2ui/web_core";
import {
  basicCatalog,
  TextApi,
  IconApi,
  ImageApi,
  VideoApi,
  AudioPlayerApi,
} from "@a2ui/web_core/catalogs/basic/v1";
import { A2uiSurface, createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

type Layout = {
  components: Array<{ id: string; component: string; [key: string]: unknown }>;
  dataModel?: Record<string, string | number | boolean | string[]>;
};

export default function renderer(
  Prose: ComponentType<{ text: string; heading?: boolean }>,
  Icon: ComponentType<{ name: string }>,
  views: Record<"Image" | "AudioPlayer" | "Video", ComponentType>,
) {
  const text = createComponentImplementation(TextApi, ({ props }) => (
    <Prose text={props.text} heading={props.variant === "caption"} />
  ));
  const icon = createComponentImplementation(IconApi, ({ props }) => <Icon name={String(props.name)} />);
  const catalog = new Catalog(
    "urn:samepage:score-assistant:1",
    "1.0",
    [
      ...Array.from(basicCatalog.components.values()).filter(
        (c) => c.name !== "Text" && c.name !== "Icon" && !Object.hasOwn(views, c.name),
      ),
      // Media views receive no model properties. Only reader context supplies sources.
      createComponentImplementation(ImageApi, () => <views.Image />),
      createComponentImplementation(AudioPlayerApi, () => <views.AudioPlayer />),
      createComponentImplementation(VideoApi, () => <views.Video />),
      text,
      icon,
    ],
    [], // No local functions, URL openers, or agent RPCs.
  );
  return function Lesson({ layout, onDraft }: { layout: Layout; onDraft: (message: string) => void }) {
    const [surface, setSurface] = useState<SurfaceModel<ReactCatalogComponent>>();
    useLayoutEffect(() => {
      const processor = new MessageProcessor([catalog]);
      const surfaceId = "lesson";
      processor.processMessages([
        {
          version: "1.0",
          createSurface: {
            surfaceId,
            catalogId: catalog.id,
            components: layout.components,
            dataModel: layout.dataModel ?? {},
          },
        },
      ]);
      setSurface(processor.model.surfacesMap.get(surfaceId));
      return () => processor.dispose();
    }, [layout]);
    useLayoutEffect(() => {
      const sub = surface?.onAction.subscribe(({ name, context }) => {
        if (name === "draft") onDraft(Object.values(context).flat().join(" ").trim());
      });
      return () => sub?.unsubscribe();
    }, [surface, onDraft]);
    return surface ? <A2uiSurface surface={surface} /> : null;
  };
}
