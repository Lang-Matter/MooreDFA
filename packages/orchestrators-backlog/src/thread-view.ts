import type {
  AgentNodeKind,
  LiveStatus,
  MetaThread,
  ThreadMemberMetadata,
  ThreadMemberView,
  ThreadView,
} from "./types.ts";

export interface ThreadSessionRootMeta {
  readonly role?: string;
  readonly typeName?: string;
  readonly kind?: AgentNodeKind;
  readonly workspaceUris?: readonly string[];
  readonly liveStatus?: LiveStatus;
  readonly lastSeenAt?: string;
  readonly createdAt?: string;
}

export interface ThreadSessionSource {
  readonly sessionId: string;
  readonly modifiedAt?: string;
  readonly liveStatus?: LiveStatus;
  readonly childCount?: number;
  readonly isLikelySubagent?: boolean;
  readonly root?: ThreadSessionRootMeta;
}

export function shortSessionId(sessionId: string): string {
  return sessionId.length > 8 ? sessionId.slice(0, 8) : sessionId;
}

export function projectLabelFromWorkspaceUri(uri: string | undefined): string | undefined {
  if (typeof uri !== "string") return undefined;
  const trimmed = uri.trim();
  if (!trimmed) return undefined;
  let pathPart = trimmed;
  try {
    pathPart = decodeURIComponent(trimmed);
  } catch {
    pathPart = trimmed;
  }
  pathPart = pathPart.replace(/^file:\/+/i, "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!pathPart) return undefined;
  const segments = pathPart.split("/").filter((segment) => segment.length > 0);
  const last = segments[segments.length - 1];
  if (!last) return undefined;
  return /^[a-zA-Z]:$/.test(last) ? undefined : last.slice(0, 120);
}

export function buildThreadMemberMetadata(
  sessionId: string,
  source: ThreadSessionSource | undefined,
): ThreadMemberMetadata {
  if (!source) {
    return {
      sessionId,
      exists: false,
      title: `Missing session ${shortSessionId(sessionId)}`,
      liveStatus: "missing",
    };
  }
  const root = source.root;
  const role = root?.role?.trim() || undefined;
  const typeName = root?.typeName?.trim() || undefined;
  const kind = root?.kind;
  const title = role || typeName || `Session ${shortSessionId(sessionId)}`;
  const project = projectLabelFromWorkspaceUri(root?.workspaceUris?.[0]);
  const lastActivity = source.modifiedAt ?? root?.lastSeenAt ?? root?.createdAt;
  const liveStatus: LiveStatus = root?.liveStatus ?? source.liveStatus ?? "idle";
  return {
    sessionId,
    exists: true,
    title,
    ...(role !== undefined ? { role } : {}),
    ...(typeName !== undefined ? { typeName } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(project !== undefined ? { project } : {}),
    ...(lastActivity !== undefined ? { lastActivity } : {}),
    liveStatus,
    ...(source.childCount !== undefined ? { childCount: source.childCount } : {}),
    ...(source.isLikelySubagent !== undefined ? { isLikelySubagent: source.isLikelySubagent } : {}),
  };
}

export function buildThreadMemberView(
  member: MetaThread["members"][number],
  meta: ThreadMemberMetadata | undefined,
): ThreadMemberView {
  const resolved = meta ?? buildThreadMemberMetadata(member.sessionId, undefined);
  return {
    ...member,
    addedAt: member.addedAt,
    order: member.order,
    ...(member.alias !== undefined ? { alias: member.alias } : {}),
    ...(member.harnessKind !== undefined ? { harnessKind: member.harnessKind } : {}),
    depth: 0,
    isOrchestrator: true,
    ...resolved,
    sessionId: member.sessionId,
  };
}

export function buildThreadViews(
  threads: readonly MetaThread[],
  metadataBySessionId: Readonly<Record<string, ThreadMemberMetadata | undefined>>,
): ThreadView[] {
  return threads.map((thread) => {
    const members = thread.members
      .slice()
      .sort((a, b) => a.order - b.order || a.addedAt.localeCompare(b.addedAt))
      .map((member) =>
        buildThreadMemberView(
          member,
          metadataBySessionId[member.sessionId] ?? metadataBySessionId[member.sessionId.toLowerCase()],
        ),
      );
    const timestamps = members
      .map((member) => member.lastActivity)
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .sort((a, b) => Date.parse(b) - Date.parse(a));
    const lastActivity = timestamps[0];
    return {
      id: thread.id,
      title: thread.title,
      name: thread.name,
      linkedProjects: [...thread.linkedProjects],
      ...(thread.harnessKind !== undefined ? { harnessKind: thread.harnessKind } : {}),
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      order: thread.order,
      archived: thread.archived,
      members,
      sessions: members,
      memberCount: members.length,
      liveMemberCount: members.filter((member) => member.exists).length,
      missingMemberCount: members.filter((member) => !member.exists).length,
      ...(lastActivity !== undefined ? { lastActivity } : {}),
    };
  });
}
