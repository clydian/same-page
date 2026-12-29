import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Form, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useMessages } from "../../i18n";
import { sharedLayerManagementResponseSchema } from "../../shared/annotations";
import { MAX_INITIAL_SHARED_LAYERS, satbLayers } from "../../shared/initial-shared-layers";
import { ViewSelector } from "../components/view-selector";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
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
    const owner = { "x-same-page-owner-user-id": userId };
    const submitted = layers.map(({ name, defaultColor }) => ({ name: name.trim(), defaultColor }));
    try {
      const response = await diagnosticFetch(`/api/choirs/${choirId}/initial-layers`, {
        method: "PUT", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        headers: { "content-type": "application/json", ...owner },
        body: JSON.stringify(custom ? { layers: submitted } : { colors }),
      }).catch(() => null);
      if (controller.signal.aborted) return;
      if (response?.ok) return setInvite(true);
      if (response && response.status !== 409) return setError(library("sharedLayerManagementFailedUpdateSharedLayer"));

      // A lost reply can leave the drive non-pristine. Confirm this submission without replaying the write.
      const current = await diagnosticFetch(`/api/choirs/${choirId}/shared-layers`, {
        cache: "no-store", headers: owner, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4_000)]),
      });
      if (!current.ok) return setError(t("create.conflict"));
      const snapshot = await parseDiagnosticResponse(current, sharedLayerManagementResponseSchema);
      if (controller.signal.aborted) return;
      const expected = custom ? submitted : satbLayers;
      const matches = snapshot.drive.id === choirId && snapshot.layers.length === expected.length &&
        snapshot.layers.every((layer, index) => layer.active && layer.deletedAt === null && layer.sortOrder === index &&
          layer.name === expected[index].name && layer.defaultColor === (custom ? submitted[index].defaultColor : colors[index]) &&
          (custom ? !satbLayers.some(item => item.slot === layer.slot) : layer.slot === satbLayers[index].slot));
      if (matches) setInvite(true);
      else setError(t("create.conflict"));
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
