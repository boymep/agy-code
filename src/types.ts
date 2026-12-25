export interface ConfigChoice {
  value: string;
  name: string;
  description?: string;
}

export interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  description?: string;
  type?: string;
  currentValue: string;
  options: ConfigChoice[];
}

export interface ModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface SlashCommand {
  name: string;
  description?: string;
  inputHint?: string;
}

export interface Usage {
  used: number;
  size: number;
  costAmount?: number;
  costCurrency?: string;
}

export interface SessionSummary {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: string;
}

export interface Attachment {
  id: string;
  name: string;
  path?: string;
  mimeType: string;
  kind: "file" | "image";
  content?: string;
  size?: number;
}

export interface SelectionContext {
  filePath: string;
  fileName: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  text: string;
  languageId: string;
}

export interface ToolLocation {
  path: string;
  line?: number;
}

export interface ToolDiff {
  path: string;
  oldText?: string;
  newText: string;
}

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export interface InlineImage {
  id: string;
  mimeType: string;
  data: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  title: string;
  kind?: string;
  status: ToolStatus;
  input?: string;
  output?: string;
  locations?: ToolLocation[];
  diff?: ToolDiff;
  images?: InlineImage[];
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface PermissionAutoRule {
  scope: "mcp" | "command";
  pattern: string;
}

export interface PermissionPrompt {
  requestId: string;
  sessionId: string;
  toolCallId?: string;
  title: string;
  detail?: string;
  options: PermissionOption[];
  alwaysAllowRule?: PermissionAutoRule;
}

export interface ElicitationEnumOption {
  const: string;
  title: string;
}

export interface ElicitationMultiSelectItems {
  anyOf?: ElicitationEnumOption[];
  enum?: string[];
}

export interface ElicitationProperty {
  type: string;
  title?: string;
  description?: string;
  oneOf?: ElicitationEnumOption[];
  enum?: string[];
  items?: ElicitationMultiSelectItems;
}

export interface ElicitationSchema {
  type: string;
  properties: Record<string, ElicitationProperty>;
  required?: string[];
}

export interface ElicitationPrompt {
  requestId: string;
  sessionId: string;
  toolCallId?: string;
  mode: string;
  message: string;
  requestedSchema: ElicitationSchema;
}

export type ElicitationAction = "accept" | "decline" | "cancel";

export interface ElicitationResult {
  action: ElicitationAction;
  content?: Record<string, unknown>;
}

export interface ElicitationAnswer {
  question: string;
  answer: string;
}

export type NoticeTone = "success" | "error";

export interface NoticeAction {
  id: "continue";
  label: string;
}

export type MessagePart =
  | { type: "thought"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; toolCallId: string };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "notice";
  tone?: NoticeTone;
  action?: NoticeAction;
  text: string;
  thoughts?: string;
  parts?: MessagePart[];
  attachments?: Attachment[];
  selection?: SelectionContext;
  masked?: string[];
  tools?: ToolCall[];
  images?: InlineImage[];
  answers?: ElicitationAnswer[];
  timestamp: number;
  streaming?: boolean;
}

export type SessionTabStatus = "idle" | "running" | "unread";

export interface SidebarSession {
  sessionId: string;
  title: string;
  updatedAt: string;
  active: boolean;
  running: boolean;
  tabStatus?: SessionTabStatus;
  archived: boolean;
}

export type QueueBehavior = "queue" | "interrupt";

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: Attachment[];
  selection?: SelectionContext;
}

export interface ChatState {
  sessionId: string;
  title: string;
  cwd: string;
  messages: ChatMessage[];
  queued: QueuedPrompt[];
  queueBehavior?: QueueBehavior;
  running: boolean;
  loading?: boolean;
  revealLabel?: string;
  configOptions: ConfigOption[];
  modes: ModeOption[];
  currentModeId: string;
  commands: SlashCommand[];
  usage?: Usage;
  selection?: SelectionContext;
  pendingPermission?: PermissionPrompt;
  pendingElicitation?: ElicitationPrompt;
  error?: string;
}

export interface PersistedWebviewState {
  sessionId?: string;
  title?: string;
  cwd?: string;
  draft?: string;
}

export type ServerStatus = "idle" | "starting" | "ready" | "error";

export type AuthLoginMode = "browser" | "code";

export type AuthUiState =
  | { status: "idle"; account?: string }
  | { status: "required"; message?: string }
  | { status: "waiting"; mode: AuthLoginMode; url?: string; message?: string }
  | { status: "error"; message: string; mode?: AuthLoginMode };

export interface AuthMethod {
  id: string;
  name?: string;
  description?: string;
}

export type HostToChatMessage =
  | { type: "init"; state: ChatState }
  | { type: "state"; state: ChatState }
  | { type: "streamDelta"; messageId: string; delta: string }
  | { type: "thoughtDelta"; messageId: string; delta: string }
  | { type: "toolUpdate"; messageId: string; tool: ToolCall }
  | { type: "permissionRequest"; prompt: PermissionPrompt }
  | { type: "permissionResolved"; requestId: string }
  | { type: "elicitationRequest"; prompt: ElicitationPrompt }
  | { type: "elicitationResolved"; requestId: string }
  | { type: "selectionChanged"; selection: SelectionContext | null }
  | { type: "attachmentAdded"; attachments: Attachment[] }
  | { type: "commandsUpdated"; commands: SlashCommand[] }
  | {
      type: "configUpdated";
      configOptions: ConfigOption[];
      modes?: ModeOption[];
      currentModeId?: string;
    }
  | { type: "usageUpdated"; usage: Usage }
  | { type: "focusComposer" }
  | { type: "error"; message: string }
  | {
      type: "fileError";
      message: string;
      path: string;
      canOpenExternal?: boolean;
      canReveal?: boolean;
    }
  | { type: "turnDone"; messageId?: string; stopReason?: string }
  | { type: "modalData"; data: ModalData }
  | {
      type: "modalError";
      kind: BuiltinModalKind;
      message: string;
      action?: ModalErrorAction;
    }
  | {
      type: "imageResolved";
      src: string;
      dataUrl?: string;
      error?: string;
      version?: string;
      unchanged?: boolean;
      epoch?: number;
    }
  | { type: "clipboardText"; text: string }
  | { type: "imageCopied"; ok: boolean; error?: string }
  | { type: "authState"; auth: AuthUiState };

export type BuiltinModalKind =
  | "permissions"
  | "mcp"
  | "plugins"
  | "models"
  | "usage"
  | "settings"
  | "remote"
  | "artifact"
  | "help";

export type ModalErrorAction = "reloadWindow";

export type LoadableModalKind = Exclude<BuiltinModalKind, "models" | "help">;

export type PermissionRuleBucket = "allow" | "ask" | "deny";

export interface PermissionsConfig {
  allow: string[];
  ask: string[];
  deny: string[];
  allowNonWorkspaceAccess: boolean;
  enableTerminalSandbox: boolean;
  settingsPath: string;
}

export interface McpServer {
  name: string;
  type: string;
  enabled: boolean;
  target: string;
}

export interface PluginEntry {
  name: string;
  displayName?: string;
  version?: string;
  description?: string;
  enabled: boolean;
}

export interface ExtensionSettings {
  defaultMode: string;
  queueBehavior: QueueBehavior;
  notifications: boolean;
  maskSensitiveData: boolean;
  useProxy: boolean;
  proxyEnvPath: string;
  binaryPath: string;
}

export type ExtensionSettingKey =
  | "defaultMode"
  | "queueBehavior"
  | "notifications"
  | "maskSensitiveData"
  | "useProxy";

export interface RemoteControlStatus {
  running: boolean;
  statusText: string;
  instanceName?: string;
  dashboardUrl: string;
  rawOutput?: string;
}

export interface ArtifactEntry {
  name: string;
  title: string;
  summary?: string;
  path: string;
  size: number;
  mtimeMs: number;
}

export type ModalData =
  | { kind: "permissions"; permissions: PermissionsConfig }
  | { kind: "mcp"; servers: McpServer[]; configPath: string }
  | { kind: "plugins"; plugins: PluginEntry[] }
  | { kind: "usage"; groups: QuotaGroup[] }
  | {
      kind: "settings";
      settings: ExtensionSettings;
      settingsPath: string;
      mcpConfigPath: string;
    }
  | { kind: "remote"; data: RemoteControlStatus }
  | { kind: "artifact"; sessionId: string; dir: string; items: ArtifactEntry[] };

export type ChatToHostMessage =
  | { type: "ready" }
  | {
      type: "send";
      text: string;
      attachments: Attachment[];
      selection?: SelectionContext;
      clientId?: string;
    }
  | { type: "cancel" }
  | { type: "setConfig"; configId: string; value: string }
  | { type: "setMode"; modeId: string }
  | {
      type: "resolvePermission";
      requestId: string;
      optionId?: string;
      cancelled?: boolean;
      alwaysAllow?: boolean;
    }
  | {
      type: "resolveElicitation";
      requestId: string;
      action: ElicitationAction;
      content?: Record<string, unknown>;
    }
  | { type: "pickFiles" }
  | { type: "pickImages" }
  | { type: "attachUris"; uris: string[] }
  | { type: "openFile"; path: string; line?: number }
  | { type: "openFileExternal"; path: string }
  | { type: "revealFile"; path: string }
  | { type: "copyFilePath"; path: string }
  | { type: "openDiff"; diff: ToolDiff }
  | { type: "newSession" }
  | { type: "copyText"; text: string }
  | { type: "readClipboard" }
  | { type: "copyImage"; dataUrl?: string; filePath?: string }
  | { type: "dismissSelection" }
  | { type: "removeQueued"; id: string }
  | { type: "sendQueuedNow"; id: string }
  | { type: "noticeAction"; messageId: string; actionId: "continue" }
  | { type: "loadModal"; kind: LoadableModalKind }
  | { type: "addPermissionRule"; bucket: PermissionRuleBucket; rule: string }
  | { type: "removePermissionRule"; bucket: PermissionRuleBucket; rule: string }
  | {
      type: "setPermissionFlag";
      flag: "allowNonWorkspaceAccess" | "enableTerminalSandbox";
      value: boolean;
    }
  | { type: "toggleMcp"; name: string; enabled: boolean }
  | {
      type: "addMcp";
      name: string;
      transport: "stdio" | "http";
      target: string;
      args: string[];
    }
  | { type: "removeMcp"; name: string }
  | { type: "togglePlugin"; name: string; enabled: boolean }
  | {
      type: "updateSetting";
      key: ExtensionSettingKey;
      value: string | boolean;
    }
  | { type: "openVsCodeSettings" }
  | { type: "reloadWindow" }
  | { type: "restartServer" }
  | { type: "resolveImage"; src: string; version?: string; epoch?: number }
  | { type: "startRemote"; name?: string; sessionOnly?: boolean }
  | { type: "stopRemote" }
  | { type: "openUrl"; url: string }
  | { type: "openArtifact"; path: string; mode: "preview" | "source" }
  | { type: "startLogin"; mode: AuthLoginMode }
  | { type: "submitAuthCode"; code: string }
  | { type: "cancelLogin" }
  | { type: "checkAuthStatus" };

export interface QuotaBucket {
  id: string;
  window: "5h" | "weekly" | string;
  remainingPercent: number;
  resetTime?: string;
  description?: string;
}

export interface QuotaGroup {
  name: string;
  buckets: QuotaBucket[];
}

export type HostToSidebarMessage =
  | { type: "sessions"; sessions: SidebarSession[]; loading?: boolean }
  | { type: "quota"; groups: QuotaGroup[]; loading?: boolean; error?: string }
  | { type: "error"; message: string }
  | { type: "status"; status: ServerStatus; message?: string }
  | { type: "authState"; auth: AuthUiState };

export type SidebarToHostMessage =
  | { type: "ready" }
  | { type: "newSession" }
  | { type: "openSession"; sessionId: string }
  | { type: "archiveSession"; sessionId: string }
  | { type: "unarchiveSession"; sessionId: string }
  | { type: "renameSession"; sessionId: string; title: string }
  | { type: "deleteSession"; sessionId: string }
  | { type: "restartServer" }
  | { type: "refreshQuota" }
  | { type: "startLogin"; mode?: AuthLoginMode }
  | { type: "openLogin" }
  | { type: "cancelLogin" };
