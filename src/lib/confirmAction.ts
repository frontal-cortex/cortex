// The desktop dialog plugin replaces window.confirm with an async function.
// Use an explicit modal with a cancel-first focus order on both transports.
import "./confirmAction.css";

export function confirmAction(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "cortex-confirm";
    dialog.setAttribute("aria-label", "Confirm action");
    const text = document.createElement("p");
    text.textContent = message;
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    cancel.autofocus = true;
    const ok = document.createElement("button");
    ok.textContent = "Confirm";
    cancel.onclick = () => dialog.close();
    ok.onclick = () => dialog.close("yes");
    dialog.append(text, cancel, ok);
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "yes");
    };
    document.body.append(dialog);
    try {
      dialog.showModal();
    } catch {
      dialog.remove();
      resolve(false);
    }
  });
}
