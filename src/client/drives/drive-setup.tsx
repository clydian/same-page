import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Form, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useMessages } from "../../i18n";
import { MAX_INITIAL_SHARED_LAYERS, satbLayers } from "../../shared/initial-shared-layers";
import { ViewSelector } from "../components/view-selector";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { Dialog } from "../navigation/overlays";
import { InviteSharing } from "../score-library/invite-sharing";
import "./drive-setup.css";

export default function DriveSetup({ choirId, choirName, userId, onClose }: {
  choirId: string; choirName: string; userId: string; onClose(): void;
}) {
  const t = useMessages("entry");
  const library = useMessages("library");
  const [invite, setInvite] = useState(false);
  const [custom, setCustom] = useState(false);
  const [colors, setColors] = useState(() => satbLayers.map(layer => layer.defaultColor));
  const [layers, setLayers] = useState([{ id: 0, name: "", defaultColor: satbLayers[0].defaultColor }]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function addLayer() {
    const unused = satbLayers.find(color => !layers.some(layer => layer.defaultColor === color.defaultColor));
    const { defaultColor } = unused ?? satbLayers[layers.length % satbLayers.length];
    setLayers([...layers, { id: layers[layers.length - 1].id + 1, name: "", defaultColor }]);
  }

  async function next() {
    if (request.current) return;
    if (!custom && colors.every((color, index) => color === satbLayers[index].defaultColor)) {
      setInvite(true);
      return;
    }
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const response = await diagnosticFetch(`/api/choirs/${choirId}/initial-layers`, {
        method: "PUT", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        headers: { "content-type": "application/json", "x-same-page-owner-user-id": userId },
        body: JSON.stringify(custom ? { layers: layers.map(({ name, defaultColor }) => ({ name, defaultColor })) } : { colors }),
      });
      if (response.ok) setInvite(true);
      else setError(response.status === 409 ? t("create.conflict") : library("sharedLayerManagementFailedUpdateSharedLayer"));
    } catch {
      if (!controller.signal.aborted) setError(t("create.conflict"));
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return <ModalOverlay className="modal-overlay" isOpen isDismissable={!busy} isKeyboardDismissDisabled={busy}
    onOpenChange={open => { if (!open) onClose(); }}>
    <Modal className="app-modal"><Dialog className="app-dialog drive-setup" exitDisabled={busy}>
      <div className="dialog-heading">
        <Heading slot="title">{invite ? library("inviteMembers") : t("create.setup")}</Heading>
        <span>{invite ? "2 / 2" : "1 / 2"}</span>
      </div>
      {invite ? <>
        <p>{t("create.inviteHint", { section: library("joinMethod") })}</p>
        <InviteSharing choirId={choirId} choirName={choirName} allowRotation={false} />
        <Button className="primary-button" onPress={onClose}>{t("create.done")}</Button>
      </> : <Form onSubmit={event => { event.preventDefault(); void next(); }}>
        <p>{t("create.intro")}</p>
        <ViewSelector label={library("sharedLayers")} value={custom ? "custom" : "satb"} disabled={busy}
          onChange={value => setCustom(value === "custom")} options={[{ id: "satb", label: "SATB" }, { id: "custom", label: t("create.custom") }]} />
        <div className="setup-layers">
          {(custom ? layers : satbLayers).map((layer, index) => {
            const label = layer.name.trim() || t("create.layerName", { index: index + 1 });
            const color = custom ? layer.defaultColor : colors[index];
            return <div className="setup-layer" key={"id" in layer ? layer.id : layer.slot}>
              <label className="setup-color" style={{ color }}>
                <input type="color" aria-label={library("driveLayerPreferencesNoteColor2", { name: label })}
                  value={color} disabled={busy} onChange={event => {
                    const defaultColor = event.target.value;
                    if (custom) setLayers(layers.map((item, i) => i === index ? { ...item, defaultColor } : item));
                    else setColors(colors.map((item, i) => i === index ? defaultColor : item));
                  }} />
              </label>
              {custom ? <>
                <input type="text" aria-label={t("create.layerName", { index: index + 1 })} value={layer.name}
                  placeholder={library("sharedLayerManagementNewSharedLayerName")} required pattern=".*\S.*" maxLength={60} disabled={busy}
                  onChange={event => setLayers(layers.map((item, i) => i === index ? { ...item, name: event.target.value } : item))} />
                {layers.length > 1 && <Button className="icon-button" aria-label={library("sharedLayerManagementDelete", { name: label })}
                  isDisabled={busy} onPress={() => setLayers(layers.filter((_, i) => i !== index))}><X size={18} /></Button>}
              </> : layer.name}
            </div>;
          })}
          {custom && <Button className="text-button" isDisabled={busy || layers.length >= MAX_INITIAL_SHARED_LAYERS}
            onPress={addLayer}>
            <Plus size={16} />{library("sharedLayerManagementAddedNewSharingLayer")}
          </Button>}
        </div>
        <p>{t("create.layersHint")}</p>
        {error && <p role="alert">{error}</p>}
        <div className="setup-actions">
          <Button className="secondary-button" isDisabled={busy} onPress={onClose}>{t("create.later")}</Button>
          <Button type="submit" className="primary-button" isDisabled={busy}>{busy ? library("saving") : t("create.next")}</Button>
        </div>
      </Form>}
    </Dialog></Modal>
  </ModalOverlay>;
}
