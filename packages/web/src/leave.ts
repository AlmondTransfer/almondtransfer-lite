// Asks before the page is left while leaving would lose something (D62). The browser asks in its own
// words, and only once the person has used the page. Phones may not ask at all.

let holds = 0;

function ask(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

/** Asks before leaving until the returned function is called. Calling it again does nothing. */
export function holdPage(): () => void {
  if (holds++ === 0) addEventListener("beforeunload", ask);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--holds === 0) removeEventListener("beforeunload", ask);
  };
}
