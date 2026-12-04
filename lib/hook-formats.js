// Hook payload formats for agents other than Kiro. Node only (plain functions, no I/O).
//
//   detectFormat(payload)            -> 'kiro' | 'claude' | 'cursor'
//   toKiroPayload(payload, format)   -> the shape runHook already understands
//   renderResult(result, format)     -> { exitCode, stdout, stderr } in the form that agent expects
//
// Claude Code: PreToolUse with tool_name Bash, Write, Edit, MultiEdit or NotebookEdit. Exit 2 plus stderr blocks, as in Kiro.
// Cursor: beforeShellExecution with a top-level `command`. It reads a JSON answer on stdout and the exit code stays 0.

/**
 * @typedef {'kiro'|'claude'|'cursor'} HookFormat
 * @typedef {{ exitCode: number, stdout: string, stderr: string }} RenderedResult
 */

export const HOOK_FORMATS = ['kiro', 'claude', 'cursor'];

const CLAUDE_TOOLS = new Set(['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** @param {unknown} v @returns {v is Record<string, any>} */
function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Which agent sent this PreToolUse payload?
 * Cursor: `hook_event_name` is `beforeShellExecution`, or there is a top-level string `command` and no `tool_input`.
 * Claude Code: `tool_name` is one of Bash, Write, Edit, MultiEdit, NotebookEdit with a `tool_input` object, or `transcript_path` is present.
 * Anything else is read as Kiro.
 * @param {unknown} payload
 * @returns {HookFormat}
 */
export function detectFormat(payload) {
  if (!isObject(payload)) return 'kiro';
  if (payload.hook_event_name === 'beforeShellExecution') return 'cursor';
  if (typeof payload.command === 'string' && !('tool_input' in payload)) return 'cursor';
  if (typeof payload.tool_name === 'string' && CLAUDE_TOOLS.has(payload.tool_name) && isObject(payload.tool_input)) return 'claude';
  if (typeof payload.transcript_path === 'string') return 'claude';
  return 'kiro';
}

/**
 * Map a payload to the Kiro shape that `runHook` reads. Never throws; a payload that is not an object comes back unchanged.
 * - kiro: unchanged.
 * - claude: `Bash` keeps `command`; `Write` and `Edit` keep `file_path` plus `content` or `new_string`; `MultiEdit` gets one
 *   `new_string` made of all `edits[].new_string` joined with newlines, so the manifest and config checks see every edit.
 * - cursor: `{ tool_name: 'execute_bash', tool_input: { command }, cwd }`.
 * @param {unknown} payload
 * @param {HookFormat} format
 * @returns {any}
 */
export function toKiroPayload(payload, format) {
  if (!isObject(payload)) return payload;
  if (format === 'cursor') {
    const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
    const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : typeof roots[0] === 'string' ? roots[0] : undefined;
    return {
      ...(typeof payload.conversation_id === 'string' ? { session_id: payload.conversation_id } : {}),
      hook_event_name: 'PreToolUse',
      ...(cwd ? { cwd } : {}),
      tool_name: 'execute_bash',
      tool_input: { command: typeof payload.command === 'string' ? payload.command : '' },
    };
  }
  if (format === 'claude' && isObject(payload.tool_input)) {
    const input = payload.tool_input;
    if (payload.tool_name === 'MultiEdit' && Array.isArray(input.edits)) {
      const joined = input.edits
        .map((e) => (isObject(e) && typeof e.new_string === 'string' ? e.new_string : ''))
        .join('\n');
      const { edits: _edits, ...rest } = input;
      return { ...payload, tool_input: { ...rest, new_string: joined } };
    }
  }
  return payload;
}

/** The first line and the `- ` lines of a block message: what a person needs to see. */
const SHORT_LINE = /^(?:banshee warning: )?- /;

/**
 * @param {string} text
 * @returns {string}
 */
function shortMessage(text) {
  const lines = text.split('\n');
  return [lines[0], ...lines.slice(1).filter((l) => SHORT_LINE.test(l))].join('\n');
}

/**
 * Turn a `runHook` result into what the agent expects.
 * Kiro and Claude Code: exit code, stdout and stderr as they are (exit 2 plus stderr blocks the call).
 * Cursor: exit 0, empty stderr, and on stdout `{ permission, user_message, agent_message }`. `permission` is `deny` when the
 * result blocked, else `allow`. `agent_message` is the full text, `user_message` its first line plus the `-` lines.
 * Warnings travel in `agent_message` with `permission: 'allow'`.
 * @param {{ exitCode: number, stdout?: string, stderr?: string }} result
 * @param {HookFormat} format
 * @returns {RenderedResult}
 */
export function renderResult(result, format) {
  const exitCode = result?.exitCode ?? 0;
  const stdout = result?.stdout ?? '';
  const stderr = result?.stderr ?? '';
  if (format !== 'cursor') return { exitCode, stdout, stderr };
  const blocked = exitCode === 2;
  const text = (blocked ? stderr : stderr || stdout).trim();
  return {
    exitCode: 0,
    stdout: JSON.stringify({ permission: blocked ? 'deny' : 'allow', user_message: text ? shortMessage(text) : '', agent_message: text }),
    stderr: '',
  };
}
