import { useEffect, useRef, useState } from "react";
import {
  defaults,
  evaluateRules,
  preferencesKey,
  parsePreferences,
  type Preferences,
  type Rules,
} from "./preferences";
import { chartDefinitions } from "./chart-config";
import { headroomChart } from "./homepage-model";
import "./personal.css";

export const choices = [
  ...chartDefinitions.filter((c) => c.id !== "capacity-headroom"),
  headroomChart,
];
export function readPreferences() {
  try {
    return parsePreferences(
      localStorage.getItem(preferencesKey) ?? "",
      new Set(choices.map((c) => c.id)),
    );
  } catch {
    return defaults;
  }
}

export function Watch({
  rules,
  readings,
  sources,
  notices,
  now,
  ready,
}: {
  rules: Rules;
  readings: Parameters<typeof evaluateRules>[1];
  sources: Parameters<typeof evaluateRules>[2];
  notices: Parameters<typeof evaluateRules>[3];
  now: number;
  ready: boolean;
}) {
  const active = useRef(new Set<string>());
  const [unavailable, setUnavailable] = useState(false);
  const rows = ready ? evaluateRules(rules, readings, sources, notices, now) : [];
  useEffect(() => {
    if (!ready) return;
    const notify =
      rules.notify && typeof Notification !== "undefined" && Notification.permission === "granted";
    if (!notify) {
      setUnavailable(rules.notify);
      active.current.clear();
      return;
    }
    for (const id of active.current) {
      if (!id.startsWith("event:") && !rows.some((row) => row.id === id)) active.current.delete(id);
    }
    for (const row of rows) {
      if (!row.known) continue;
      if (row.id === "grid" || row.id.startsWith("event:"))
        for (const key of active.current)
          if (key.startsWith("event:") && key !== row.id) active.current.delete(key);
      if (!row.message) {
        active.current.delete(row.id);
        continue;
      }
      if (active.current.has(row.id)) continue;
      active.current.add(row.id);
      try {
        new Notification("ERCOT Grid Dashboard", { body: row.message, tag: "ercot-" + row.id });
        setUnavailable(false);
      } catch {
        setUnavailable(true);
      }
    }
  }, [ready, rows, rules.notify]);
  const messages = [...new Set(rows.flatMap((row) => (row.message ? [row.message] : [])))];
  if (ready && !messages.length && !unavailable && !rows.some((r) => !r.known)) return null;
  return (
    <aside className="watch-strip" role="status">
      <strong>Live alerts</strong>
      {messages.map((m) => (
        <span key={m}>{m}</span>
      ))}
      {(!ready || rows.some((r) => !r.known)) && <span>Waiting for current readings</span>}
      {unavailable && <span>Browser notifications unavailable. Alerts appear here.</span>}
    </aside>
  );
}

export function PersonalDashboard({
  saved,
  commit,
}: {
  saved: Preferences;
  commit: (next: Preferences) => void;
}) {
  const [draft, setDraft] = useState(saved);
  const [name, setName] = useState(saved.active || "Favorites");
  const [selected, setSelected] = useState(
    saved.layouts.find((l) => l.name === saved.active)?.charts ?? [],
  );
  const [error, setError] = useState("");
  const rules = draft.rules;
  const update = (patch: Partial<Rules>) => setDraft({ ...draft, rules: { ...rules, ...patch } });
  const select = (value: string) => {
    setDraft({ ...draft, active: value });
    setName(value || "Favorites");
    setSelected(draft.layouts.find((l) => l.name === value)?.charts ?? []);
  };
  function save(layout: boolean) {
    let next = draft;
    if (layout) {
      const trimmed = name.trim();
      if (!trimmed || !selected.length) {
        setError("Name the layout and select at least one chart.");
        return;
      }
      if (trimmed !== draft.active && draft.layouts.some((l) => l.name === trimmed)) {
        setError("Choose a different name or select the existing layout.");
        return;
      }
      const rest = draft.layouts.filter((l) => l.name !== draft.active);
      if (rest.length >= 12) {
        setError("Remove a layout before adding another.");
        return;
      }
      next = { ...draft, active: trimmed, layouts: [...rest, { name: trimmed, charts: selected }] };
    }
    try {
      localStorage.setItem(preferencesKey, JSON.stringify(next));
    } catch {
      setError("Browser storage is unavailable. Settings could not be saved.");
      return;
    }
    commit(next);
  }
  return (
    <div className="personal">
      <section>
        <h3>Overview layout</h3>
        <label>
          Saved on this device
          <select value={draft.active} onChange={(e) => select(e.target.value)}>
            <option value="">Standard overview</option>
            {draft.layouts.map((l) => (
              <option key={l.name}>{l.name}</option>
            ))}
          </select>
        </label>
        <details>
          <summary>{draft.active ? "Edit favorites" : "Create a layout"}</summary>
          <div className="layout-editor">
            <label>
              Layout name
              <input maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <ol>
              {selected.map((id, i) => {
                const title = choices.find((c) => c.id === id)!.title;
                return (
                  <li key={id}>
                    <span>{title}</span>
                    <button
                      disabled={i === 0}
                      aria-label={"Move up " + title}
                      onClick={() => {
                        const copy = selected.slice();
                        copy.splice(i, 1);
                        copy.splice(i - 1, 0, id);
                        setSelected(copy);
                      }}
                    >
                      ↑
                    </button>
                    <button
                      aria-label={"Remove " + title}
                      onClick={() => setSelected(selected.filter((x) => x !== id))}
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ol>
            <label>
              Add a favorite
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) setSelected([...selected, e.target.value]);
                }}
              >
                <option value="">Choose chart…</option>
                {choices
                  .filter((c) => !selected.includes(c.id))
                  .map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.title}
                    </option>
                  ))}
              </select>
            </label>
            <div className="personal-actions">
              <button className="apply" onClick={() => save(true)}>
                Save layout
              </button>
              {draft.active && (
                <button
                  onClick={() => {
                    setDraft({
                      ...draft,
                      layouts: draft.layouts.filter((l) => l.name !== draft.active),
                      active: "",
                    });
                    setSelected([]);
                    setName("Favorites");
                  }}
                >
                  Remove layout
                </button>
              )}
            </div>
          </div>
        </details>
      </section>
      <section>
        <h3>Live alerts</h3>
        <p>
          Checked while this dashboard is open and updating. Leave a threshold blank to disable it.
        </p>
        <label>
          <input
            type="checkbox"
            checked={rules.grid}
            onChange={(e) => update({ grid: e.target.checked })}
          />
          Active grid watches and emergencies
        </label>
        <label>
          <input
            type="checkbox"
            checked={rules.negative}
            onChange={(e) => update({ negative: e.target.checked })}
          />
          Negative Houston Hub price
        </label>
        <label>
          Houston Hub at or above ($/MWh)
          <input
            type="number"
            step="any"
            value={rules.price ?? ""}
            placeholder="Off"
            onChange={(e) =>
              update({
                price: Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : null,
              })
            }
          />
        </label>
        <label>
          Headroom at or below (GW)
          <input
            type="number"
            step="any"
            min="0"
            value={rules.headroom ?? ""}
            placeholder="Off"
            onChange={(e) =>
              update({
                headroom: Number.isFinite(e.target.valueAsNumber)
                  ? Math.max(0, e.target.valueAsNumber)
                  : null,
              })
            }
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={rules.notify}
            onChange={async (e) => {
              if (!e.target.checked) {
                update({ notify: false });
                return;
              }
              if (typeof Notification !== "undefined") {
                try {
                  if ((await Notification.requestPermission()) === "granted") {
                    setDraft((d) => ({ ...d, rules: { ...d.rules, notify: true } }));
                    setError("");
                    return;
                  }
                } catch {}
              }
              setError("Browser notifications unavailable. You can still use in-page alerts.");
            }}
          />
          Also show browser notifications
        </label>
      </section>
      {error && <p role="alert">{error}</p>}
      <button
        className="apply"
        onClick={() =>
          save(
            name !== (draft.active || "Favorites") ||
              selected.join(",") !==
                (draft.layouts.find((l) => l.name === draft.active)?.charts ?? []).join(","),
          )
        }
      >
        Apply settings
      </button>
    </div>
  );
}
