import {
  type MailboxEnvelope,
  type MailboxKind,
  type MailboxSendInput,
  type MailboxStatus,
  type MailboxStore,
} from "./mailbox.ts";

export interface BacklogRecipientLike {
  readonly mode?: string;
  readonly conversationId?: string;
  readonly role?: string;
  readonly typeName?: string;
  readonly syntaxToken?: string;
}

export interface BacklogItemLike {
  readonly id: string;
  readonly kind?: string;
  readonly title?: string;
  readonly body?: string;
  readonly status?: string;
  readonly tags?: readonly string[];
  readonly recipient?: BacklogRecipientLike;
  readonly threadId?: string;
  readonly linkedProjects?: readonly string[];
  readonly harnessKind?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly sentAt?: string;
}

export interface BacklogUpsertInputLike {
  kind: "prompt" | "note";
  title: string;
  body: string;
  status: "draft" | "held" | "sent";
  tags: string[];
  dispatchMode: "existing";
  recipient:
    | { mode: "general" }
    | { mode: "target"; conversationId: string; role: string; typeName: string; syntaxToken: string };
  threadId?: string;
  linkedProjects?: string[];
  harnessKind?: string;
  sentAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

const BACKLOG_HARNESS_TO_MAILBOX: Record<string, string> = {
  Google: "antigravity",
  Anthropic: "claude",
  Codex: "codex",
  OpenCode: "opencode",
  Moore: "moorefsm",
};

const MAILBOX_HARNESS_TO_BACKLOG: Record<string, string> = {
  antigravity: "Google",
  agy: "Google",
  claude: "Anthropic",
  codex: "Codex",
  opencode: "OpenCode",
  moorefsm: "Moore",
  turing: "Moore",
};

export function mailboxHarnessFromBacklogKind(kind: string | undefined): string | undefined {
  if (!kind) return undefined;
  return BACKLOG_HARNESS_TO_MAILBOX[kind] ?? kind.toLowerCase();
}

export function backlogHarnessFromMailboxHarness(harness: string | undefined): string | undefined {
  if (!harness) return undefined;
  return MAILBOX_HARNESS_TO_BACKLOG[harness.toLowerCase()] ?? harness;
}

export function backlogKindToMailboxKind(kind: string | undefined): MailboxKind {
  return kind === "note" ? "event" : "task";
}

export function mailboxKindToBacklogKind(kind: MailboxKind): "prompt" | "note" {
  return kind === "task" || kind === "handoff" || kind === "alert" || kind === "reply" ? "prompt" : "note";
}

export function mailboxStatusToBacklogStatus(status: MailboxStatus): "draft" | "held" | "sent" {
  if (status === "acked") return "sent";
  if (status === "failed") return "draft";
  return "held";
}

export function backlogItemToMailboxInput(item: BacklogItemLike): MailboxSendInput {
  const recipient = item.recipient ?? { mode: "general" };
  const to: NonNullable<MailboxSendInput["to"]> = { channel: "orchestrators-backlog" };
  const harness = mailboxHarnessFromBacklogKind(item.harnessKind);
  if (harness) to.harness = harness;
  if (recipient.mode === "target") {
    if (recipient.role) to.actor = recipient.role;
    if (recipient.conversationId) to.session_id = recipient.conversationId;
  } else {
    to.actor = "general";
  }
  const pointers: string[] = [`orchestrators-backlog:${item.id}`];
  for (const project of item.linkedProjects ?? []) {
    if (project && pointers.length < 32) pointers.push(project);
  }
  for (const tag of item.tags ?? []) {
    if (tag && pointers.length < 32) pointers.push(`tag:${tag}`);
  }
  const input: MailboxSendInput = {
    from: { harness: "moorefsm", actor: "orchestrators-backlog", workspace: "orchestrators-backlog" },
    to,
    kind: backlogKindToMailboxKind(item.kind),
    topic: item.title ?? "",
    body: item.body ?? "",
    pointers,
  };
  if (item.createdAt) input.created_at = item.createdAt;
  return input;
}

export function mailboxEnvelopeToBacklogInput(env: MailboxEnvelope): BacklogUpsertInputLike {
  const recipient: BacklogUpsertInputLike["recipient"] = env.to.session_id
    ? {
        mode: "target",
        conversationId: env.to.session_id,
        role: env.to.actor ?? "mailbox",
        typeName: env.to.harness ?? "mailbox",
        syntaxToken: `@${env.to.actor ?? "mailbox"}`,
      }
    : { mode: "general" };
  const tags = ["mailbox", env.kind, `from:${env.from.harness}`];
  for (const pointer of env.pointers) {
    if (pointer.startsWith("tag:")) tags.push(pointer.slice(4));
  }
  const linkedProjects = env.pointers.filter(
    (pointer) => !pointer.startsWith("orchestrators-backlog:") && !pointer.startsWith("tag:"),
  );
  const input: BacklogUpsertInputLike = {
    kind: mailboxKindToBacklogKind(env.kind),
    title: env.topic || `[mailbox:${env.kind}] ${env.from.harness}/${env.from.actor}`,
    body: env.body,
    status: mailboxStatusToBacklogStatus(env.status),
    tags: Array.from(new Set(tags)),
    dispatchMode: "existing",
    recipient,
    createdAt: env.created_at,
    updatedAt: env.created_at,
  };
  if (env.to.channel && env.to.channel !== "orchestrators-backlog") input.threadId = env.to.channel;
  if (linkedProjects.length > 0) input.linkedProjects = linkedProjects;
  const harnessKind = backlogHarnessFromMailboxHarness(env.to.harness);
  if (harnessKind) input.harnessKind = harnessKind;
  if (env.status === "acked") input.sentAt = env.created_at;
  return input;
}

export function sendBacklogItemToMailbox(store: MailboxStore, item: BacklogItemLike): MailboxEnvelope {
  return store.send(backlogItemToMailboxInput(item));
}
