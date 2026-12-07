/** Wire messages for an installed panel tool's iframe to ask its assigned bot's model for tool-free text. */
export const PANEL_TOOL_MODEL_REQUEST = "openmausbot:panel-tool-model";
export const PANEL_TOOL_MODEL_RESPONSE = "openmausbot:panel-tool-model-result";

export interface PanelToolModelTextResult {
  text: string;
  model: { instanceId: string; model: string };
}
