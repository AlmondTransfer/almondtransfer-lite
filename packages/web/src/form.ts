// The options on the first page's two forms (ask.ts, share.ts): rows of choices, a name and a message.
import { h, type Child } from "./dom.ts";
import { timeLeft } from "./words.ts";

/** A link's time as a choice: "10 min", "1 hour", "3 days". */
export const duration = (seconds: number) =>
  seconds < 3600 ? `${String(seconds / 60)} min` : timeLeft(seconds * 1000);

/** What is chosen at first: `preferred`, or a plan's largest where it does not offer that. */
export const first = (preferred: number, values: readonly number[]) =>
  values.includes(preferred) ? preferred : Math.max(...values);

/** A row of choices, one of them chosen. */
export function choices(
  name: string,
  legend: string,
  values: readonly number[],
  preferred: number,
  label: (value: number) => string,
  hint?: HTMLElement,
): HTMLFieldSetElement {
  const chosenFirst = first(preferred, values);
  return h(
    "fieldset",
    {},
    h("legend", { class: "label" }, legend),
    h(
      "div",
      { class: "seg" },
      ...values.flatMap((value) => {
        const id = `${name}-${String(value)}`;
        const input = h("input", {
          attrs: { type: "radio", name, id, value: String(value) },
        });
        input.checked = value === chosenFirst;
        return [input, h("label", { attrs: { for: id } }, label(value))];
      }),
    ),
    hint,
  );
}

export const chosen = (form: HTMLFormElement, name: string) =>
  Number(new FormData(form).get(name));

/** Marks a form while it makes its links, so that its page is not changed under it (home.ts). */
export function working(form: HTMLFormElement, on: boolean): void {
  if (on) form.dataset["working"] = "";
  else delete form.dataset["working"];
}

/** The name and the message, both optional. */
export function noteFields(examples: { name: string; message: string }) {
  const name = h("input", {
    class: "input",
    attrs: {
      id: "name",
      type: "text",
      maxlength: "60",
      placeholder: examples.name,
    },
  });
  const message = h("textarea", {
    class: "input",
    attrs: {
      id: "message",
      rows: "2",
      maxlength: "500",
      placeholder: examples.message,
    },
  });
  const field = (label: string, input: HTMLElement) =>
    h(
      "div",
      {},
      h(
        "label",
        { class: "label", attrs: { for: input.id } },
        label,
        " ",
        h("span", { class: "label-note" }, "(optional)"),
      ),
      input,
    );
  return {
    fields: [field("Name", name), field("Message", message)],
    values: () => ({ name: name.value.trim(), message: message.value.trim() }),
  };
}

/** The box they are in. */
export const optionsBox = (...body: Child[]) =>
  h(
    "section",
    { class: "options", attrs: { "aria-labelledby": "options-title" } },
    h(
      "h2",
      { class: "options-head", attrs: { id: "options-title" } },
      "Options",
    ),
    h("div", { class: "options-body" }, ...body),
  );
