import { useRef } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { Button, DialogTrigger, Heading, Label, Popover, Radio, RadioGroup } from "react-aria-components";
import { useMessages } from "../../i18n";
import type { MaterialsSort } from "../materials/materials-view-state";
import { Dialog } from "../navigation/overlays";
import { librarySortDirection, type LibrarySort, type LibrarySortDirection, type LibrarySortPreference } from "./library-view-state";

interface SortOption<Sort> {
  value: Sort;
  label: string;
  optionLabel?: string;
  order?: "name" | "time";
}

const scoreOptions: readonly SortOption<LibrarySort>[] = [
  { value: "name", label: "attachmentName", order: "name" },
  { value: "updated", label: "librarySortControlLatestUpdates", order: "time" },
  { value: "opened", label: "librarySortControlRecentlyOpened", optionLabel: "librarySortControlMachineRecentlyOpened", order: "time" },
];

const materialOptions: readonly SortOption<MaterialsSort>[] = [
  { value: "format", label: "materials.sortFormat", order: "name" },
  { value: "name", label: "attachmentName", order: "name" },
  { value: "updated", label: "librarySortControlLatestUpdates", order: "time" },
  { value: "manual", label: "materials.sortManual" },
];

interface SortControlProps<Sort extends string> {
  view: LibrarySortPreference<Sort>;
  disabled?: boolean;
  onSort(value: Sort): void;
  onDirection(value: LibrarySortDirection): void;
}

export function ScoreSortControl(props: SortControlProps<LibrarySort>) {
  return <LibrarySortControl {...props} options={scoreOptions} dialogLabel="librarySortControlScoreSorting" />;
}

export function MaterialsSortControl(props: SortControlProps<MaterialsSort>) {
  return <LibrarySortControl {...props} options={materialOptions} dialogLabel="materials.sorting" />;
}

function LibrarySortControl<Sort extends string>({ view, disabled, onSort, onDirection, options, dialogLabel }: SortControlProps<Sort> & {
  options: readonly SortOption<Sort>[];
  dialogLabel: string;
}) {
  const t = useMessages("library");
  const selected = options.find(option => option.value === view.sort) ?? options[0];
  const direction = librarySortDirection(view);
  const time = selected.order === "time";
  const label = t(selected.label);
  const asc = time ? t("librarySortControlEarliestFirst") : t("librarySortControlAscendingOrderZ");
  const desc = time ? t("librarySortControlLatestFirst") : t("librarySortControlDescendingOrderZ");
  const order = time ? (direction === "asc" ? asc : desc)
    : t(direction === "asc" ? "librarySortControlAscendingOrder" : "librarySortControlDescendingOrder");
  const trigger = useRef<HTMLButtonElement>(null);
  // The radio takes focus after a touch selection, which can undo an earlier scroll.
  const showFirstResult = () => requestAnimationFrame(() => {
    if (trigger.current?.isConnected) document.documentElement.scrollTop = 0;
  });
  const Arrow = direction === "asc" ? ArrowUp : ArrowDown;
  return <DialogTrigger>
    <Button ref={trigger} className="library-sort-trigger" isDisabled={disabled}
      aria-label={selected.order ? t("librarySortControlSort", { value1: label, order }) : t("materials.sortManualActive")}>
      <span>{label}</span>{selected.order && <Arrow size={14} aria-hidden="true" />}
    </Button>
    <Popover className="library-sort-popover" placement="bottom start"><Dialog aria-label={t(dialogLabel)} data-no-native-selection>{({ close }) => <>
      <div className="dialog-heading"><Heading slot="title">{t("librarySortControlArrangement")}</Heading><Button className="icon-button" aria-label={t("librarySortControlTurnOffSortingOptions")} onPress={close}><X size={20} aria-hidden="true" /></Button></div>
      <RadioGroup className="library-sort-options" value={view.sort} onChange={value => {
        const option = options.find(option => option.value === value);
        if (!option) return;
        onSort(option.value);
        showFirstResult();
      }}>
        <Label>{t("librarySortControlSort2")}</Label>
        {options.map(option => <SortRadio key={option.value} value={option.value} label={t(option.optionLabel ?? option.label)} />)}
      </RadioGroup>
      {selected.order && <RadioGroup className="library-sort-options" value={direction} onChange={value => {
        if (value !== "asc" && value !== "desc") return;
        onDirection(value);
        showFirstResult();
      }}>
        <Label>{t(view.sort === "format" ? "materials.sortWithinFormat" : "librarySortControlOrder")}</Label>
        <SortRadio value="asc" label={asc} /><SortRadio value="desc" label={desc} />
      </RadioGroup>}
    </>}</Dialog></Popover>
  </DialogTrigger>;
}

function SortRadio({ value, label }: { value: string; label: string }) {
  return <Radio value={value}>
    <span className="library-sort-radio-mark" aria-hidden="true" />
    <span className="library-sort-label">{label}</span>
  </Radio>;
}
