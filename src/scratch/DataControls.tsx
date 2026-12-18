import { type FormEvent, useState } from "react";
import type { NewBlock } from "./edit";
import { PaletteBlock } from "./BlockView";
import type { ScratchData, ScratchDataKind } from "./data";
import { DataDialog } from "./DataDialog";
const dataKey = ({ kind, owner, id }: Pick<ScratchData, "kind" | "owner" | "id">) => JSON.stringify([kind, owner, id]);
const referenceCount = (count: number) => `${count} ${count === 1 ? "block still references" : "blocks still reference"}`;

export function DataControls({ data, variableBlocks, listBlocks, targetName, stageName, disabled, onCreate, onRename, onDelete, countReferences, onDragStart }: {
  data: ScratchData[];
  variableBlocks: NewBlock[];
  listBlocks: NewBlock[];
  targetName: string;
  stageName?: string;
  disabled: boolean;
  onCreate: (owner: string, kind: ScratchDataKind, name: string) => string | null | Promise<string | null>;
  onRename: (entry: ScratchData, name: string) => boolean | Promise<boolean>;
  onDelete: (entry: ScratchData) => void | Promise<boolean>;
  countReferences: (entry: ScratchData) => number;
  onDragStart: (spec: NewBlock) => React.PointerEventHandler;
}) {
  const [selectedKey, setSelectedKey] = useState("");
  const [creating, setCreating] = useState<ScratchDataKind | null>(null);
  const [mode, setMode] = useState<"rename" | "delete" | null>(null);
  const [message, setMessage] = useState("");
  const entry = data.find((candidate) => dataKey(candidate) === selectedKey) ?? data[0];
  const refs = mode === "delete" && entry ? countReferences(entry) : 0;

  const open = (nextMode: typeof mode) => {
    setMessage("");
    setMode(nextMode);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mode === "delete" && entry) {
      await onDelete(entry);
      setMessage(refs ? `Deleted ${entry.name}. ${referenceCount(refs)} it.` : `Deleted ${entry.name}.`);
      setMode(null);
      return;
    }
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    if (!name) {
      setMessage("Enter a name.");
      return;
    }
    if (mode === "rename" && entry && entry.name !== name && !await onRename(entry, name)) {
      setMessage(`A ${entry.kind} named “${name}” is already in scope.`);
      return;
    }
    open(null);
  };

  const button = (label: string, nextMode: typeof mode) => (
    <button type="button" className="sb-editor__save" onClick={() => open(nextMode)}>{label}</button>
  );

  const blocks = (specs: NewBlock[]) => (
    <div className="sb-group__blocks">
      {specs.map((spec) => (
        <div className="sb-palette__drag" key={`${spec.opcode}:${spec.fields?.VARIABLE?.[1] ?? spec.fields?.LIST?.[1] ?? ""}`} onPointerDown={onDragStart(spec)}>
          <PaletteBlock opcode={spec.opcode} spec={spec} />
        </div>
      ))}
    </div>
  );

  return (
    <>
      <button type="button" className="sb-data__create" disabled={disabled} onClick={() => setCreating("variable")}>Make a variable</button>
      {blocks(variableBlocks)}
      <button type="button" className="sb-data__create sb-data__create--list" disabled={disabled} onClick={() => setCreating("list")}>Make a list</button>
      {blocks(listBlocks)}
      <details className="sb-data">
        <summary>Manage variables and lists</summary>
        <fieldset disabled={disabled} aria-label="Manage variables and lists">
          {entry ? (
            <>
              <label>
                Variable or list
                <select value={dataKey(entry)} onChange={(event) => {
                  setSelectedKey(event.target.value);
                  open(null);
                }}>
                  {data.map((candidate) => (
                    <option key={dataKey(candidate)} value={dataKey(candidate)}>
                      {candidate.name} · {candidate.isStage ? "all sprites" : "this sprite"} {candidate.kind}
                    </option>
                  ))}
                </select>
              </label>
              <div>Initial value <output className="sb-data__value">{JSON.stringify(entry.value)}</output></div>
              <div className="sb-data__actions">{button("Rename", "rename")}{button("Delete", "delete")}</div>
            </>
          ) : null}
          {mode ? (
            <form key={mode} className="sb-data__form" onSubmit={submit}>
              {mode === "delete" && entry ? (
                <p className="sb-data__warning">Delete “{entry.name}”?{refs ? ` ${referenceCount(refs)} it.` : ""}</p>
              ) : (
                <label>
                  Rename {entry?.kind ?? "data"}
                  <input type="text" name="name" required autoFocus defaultValue={entry?.name} />
                </label>
              )}
              <div className="sb-data__actions">
                <button type="submit" className="sb-editor__save">{mode === "delete" ? "Confirm delete" : "Apply name"}</button>
                {button("Cancel", null)}
              </div>
            </form>
          ) : null}
          {message ? <p className="sb-data__warning" role="status">{message}</p> : null}
        </fieldset>
      </details>
      {creating ? (
        <DataDialog
          kind={creating}
          targetName={targetName}
          stageName={stageName}
          onCancel={() => setCreating(null)}
          onCreate={async (owner, name) => {
            const id = await onCreate(owner, creating, name);
            if (id) {
              setSelectedKey(dataKey({ kind: creating, owner, id }));
              setCreating(null);
            }
            return id;
          }}
        />
      ) : null}
    </>
  );
}
