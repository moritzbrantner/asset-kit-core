import type { Control, Value, Values } from "./scene.ts";

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, properties: Partial<Omit<HTMLElementTagNameMap[K], "style">> & Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(properties)) {
    if (key in node) (node as unknown as Record<string, unknown>)[key] = value;
    else node.setAttribute(key, String(value));
  }
  node.append(...children);
  return node;
}

export const defaults = (controls: Control[] = []): Values => Object.fromEntries(controls.map((c) => [c.key, c.value]));

/** Read a value from the address. Anything out of range falls back to the default. */
export function parse(control: Control, raw: string | null): Value {
  if (raw === null) return control.value;
  switch (control.type) {
    case "toggle": return raw === "1" || raw === "true";
    case "choice": return control.options.some((o) => (typeof o === "string" ? o : o.value) === raw) ? raw : control.value;
    case "seed": return Number.isSafeInteger(Number(raw)) ? Number(raw) : control.value;
    case "range": {
      const n = Number(raw);
      return raw !== "" && Number.isFinite(n) ? Math.min(control.max, Math.max(control.min, n)) : control.value;
    }
  }
}
/** Whole limits mean whole steps, unless the scene says otherwise. */
const stepOf = (c: Control & { type: "range" }) => c.step ?? ([c.min, c.max, c.value].every(Number.isInteger) && c.max - c.min >= 2 ? 1 : 0.01);
const shown = (n: number, step = 0.01) => n.toFixed(Math.max(0, Math.min(3, -Math.floor(Math.log10(step) + 1e-9))));

export function controlPanel(controls: Control[], values: Values, change: (control: Control, value: Value) => void) {
  return controls.map((control) => {
    const id = `control-${control.key}`;
    const row = element("div");
    row.className = `control ${control.type}`;
    const label = element("label", { htmlFor: id }, control.label);
    if (control.type === "range") {
      const output = element("output", { for: id });
      const write = (n: number) => { output.value = `${shown(n, stepOf(control))}${control.unit ? ` ${control.unit}` : ""}`; };
      const input = element("input", { id, type: "range", min: String(control.min), max: String(control.max), step: String(stepOf(control)) });
      input.value = String(values[control.key]);
      write(Number(input.value));
      input.oninput = () => { write(input.valueAsNumber); change(control, input.valueAsNumber); };
      row.append(label, output, input);
    } else if (control.type === "choice") {
      const items = control.options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
      if (items.length <= 4) {
        const group = element("div", { role: "radiogroup", ariaLabel: control.label });
        group.className = items.reduce((n, o) => n + o.label.length + 3, 0) > 36 ? "segments pairs" : "segments";
        for (const item of items) {
          const input = element("input", { type: "radio", name: id, value: item.value, checked: values[control.key] === item.value });
          input.onchange = () => change(control, item.value);
          group.append(element("label", {}, input, element("span", {}, item.label)));
        }
        row.append(element("span", { className: "name" }, control.label), group);
      } else {
        const select = element("select", { id }, ...items.map((o) => element("option", { value: o.value }, o.label)));
        select.value = String(values[control.key]);
        select.onchange = () => change(control, select.value);
        row.append(label, select);
      }
    } else if (control.type === "toggle") {
      const input = element("input", { id, type: "checkbox", checked: values[control.key] === true });
      input.onchange = () => change(control, input.checked);
      row.append(input, label);
    } else {
      const input = element("input", { id, type: "number", step: "1" });
      input.value = String(values[control.key]);
      input.onchange = () => { if (Number.isSafeInteger(input.valueAsNumber)) change(control, input.valueAsNumber); };
      const roll = element("button", { type: "button", onclick: () => { input.value = String(1 + Math.floor(Math.random() * 9999)); change(control, input.valueAsNumber); } }, "Another");
      row.append(label, input, roll);
    }
    if (control.hint) row.append(element("small", {}, control.hint));
    return row;
  });
}
