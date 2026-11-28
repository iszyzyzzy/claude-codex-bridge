import { glob, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export async function readSession({
  threadId,
  cursor,
  limit,
  includeTools,
}: {
  threadId: string;
  cursor: number;
  limit: number;
  includeTools: boolean;
}) {
  const root = process.env.CODEX_HOME || join(homedir(), ".codex");
  const pattern = `{sessions,archived_sessions}/**/rollout-*-${threadId.toLowerCase()}.jsonl`;
  for await (const relative of glob(pattern, { cwd: root })) {
    const file = await open(join(root, relative), "r");
    try {
      const { size } = await file.stat();
      if (cursor > size) throw new Error("游标超出日志范围");
      let nextCursor = cursor;
      const records = [];
      if (cursor < size) {
        // 以打开时的长度为界；未写完的一行留给下一次读取。
        const stream = file.createReadStream({
          start: cursor,
          end: size - 1,
          autoClose: false,
        });
        let fragments: Buffer[] = [];
        for await (const chunk of stream) {
          let start = 0;
          for (
            let end = chunk.indexOf(10);
            end >= 0;
            end = chunk.indexOf(10, start)
          ) {
            fragments.push(chunk.subarray(start, end));
            const line = Buffer.concat(fragments);
            fragments = [];
            start = end + 1;
            nextCursor += line.length + 1;
            const { timestamp, type, payload } = JSON.parse(
              line.toString("utf8"),
            );
            const kind = payload?.type;
            let text: string;
            if (
              type === "response_item" &&
              kind === "message" &&
              ["user", "assistant"].includes(payload.role)
            ) {
              text = payload.content
                .map((part: { text?: string }) => part.text ?? "")
                .join("");
            } else if (
              type === "event_msg" &&
              ["task_started", "task_complete", "turn_aborted"].includes(kind)
            ) {
              text = payload.reason ?? "";
            } else if (
              includeTools &&
              type === "response_item" &&
              [
                "function_call",
                "function_call_output",
                "custom_tool_call",
                "custom_tool_call_output",
              ].includes(kind)
            ) {
              text = JSON.stringify(payload);
            } else continue;
            records.push({
              timestamp,
              kind,
              role: payload.role,
              phase: payload.phase,
              turnId: payload.turn_id,
              text: text.slice(0, 20000),
              truncated: text.length > 20000,
            });
            if (records.length === limit)
              return {
                threadId,
                records,
                nextCursor,
                hasMore: nextCursor < size,
              };
          }
          fragments.push(chunk.subarray(start));
        }
      }
      return { threadId, records, nextCursor, hasMore: false };
    } finally {
      await file.close();
    }
  }
  throw new Error(`未找到会话 ${threadId}`);
}
