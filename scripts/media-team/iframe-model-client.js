const REQUEST = "openmausbot:panel-tool-model";
const RESPONSE = "openmausbot:panel-tool-model-result";

/** Browser-side client for an iframe panel tool. The host still checks its manifest and bot assignment. */
export function generateWithBotModel({ prompt, system, timeoutMs = 125_000 }) {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("The assistant model request timed out."));
    }, timeoutMs);
    const onMessage = (event) => {
      if (event.source !== window.parent || event.data?.type !== RESPONSE || event.data?.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (event.data.ok) resolve({ text: event.data.text, model: event.data.model });
      else reject(new Error(event.data.error || "The assistant model request failed."));
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: REQUEST, requestId, prompt, system }, "*");
  });
}
