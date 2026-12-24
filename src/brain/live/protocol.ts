/**
 * The Live Interactions API wire protocol, as far as Seeker uses it.
 *
 * Sources, all read on 2026-12-24 (the API is `v1beta` and may change):
 * - https://aistudio.google.com/docs/live-api/live-interactions (endpoints, the wire events reference)
 * - https://aistudio.google.com/docs/live-api/duplex (Duplex 1's WebSocket rules and limitations)
 * - https://aistudio.google.com/docs/models/gemini-live-duplex-1 (billing and the usage counters)
 * - the published `@google/genai` 3.12.0 package (exact field names, the `api-revision` header, frame batching)
 * - one live probe of the WebSocket endpoint with an invalid key (the error event and close code below)
 *
 * Every frame is UTF-8 JSON text: one event object, or `{ "events": [...] }` carrying several.
 */

export const LIVE_BASE_URL = 'https://generativelanguage.googleapis.com';
export const LIVE_API_VERSION = 'v1beta';
/** The revision `@google/genai` 3.12.0 sends in its `api-revision` header on the WebSocket upgrade. */
export const LIVE_API_REVISION = '2026-05-20';
export const DUPLEX_1 = 'gemini-live-duplex-1';
export const LIVE_1 = 'gemini-live-1';
/** Duplex 1's only input audio format; also what the API assumes when `audio_config.input_stream` is omitted. */
export const INPUT_AUDIO_MIME = 'audio/pcm;rate=16000';
/** A Duplex 1 session with no connected client, or no audio arriving, is terminated after this long. */
export const DUPLEX_IDLE_TIMEOUT_MS = 60_000;
/** One connection ("stream leg") lasts at most this long before the server asks for a reconnect. */
export const MAX_STREAM_LEG_MS = 60 * 60_000;
/** The close code the server uses after `interaction.requires_reconnection`. */
export const CLOSE_NORMAL = 1000;
/** Observed live: the close code after an `error` event for an invalid API key. */
export const CLOSE_INVALID_PAYLOAD = 1007;

export type ThinkingLevel = 'low' | 'medium' | 'high';

/** A custom function the model may call. JSON Schema with lowercase type names. */
export interface FunctionTool {
  type: 'function';
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description?: string; enum?: readonly string[] }>;
    required?: readonly string[];
  };
}

export type LiveTool = FunctionTool | { type: 'google_search' };

export interface LiveGenerationConfig {
  /** Depth of the background reasoning model that makes tool calls. Duplex 1 rejects `minimal`. */
  thinking_level?: ThinkingLevel;
  speech_config?: { voice?: string; language?: string } | { voice?: string; language?: string }[];
  audio_config?: { input_stream?: string };
}

/** Body of `POST /v1beta/interactions` for a live session. `store: false` is mandatory. */
export interface CreateInteractionBody {
  model: string;
  store: false;
  system_instruction?: string;
  tools?: LiveTool[];
  generation_config?: LiveGenerationConfig;
  /** Context seeded at creation. With `input_mode: 'silent'` the model takes it in without replying. */
  input?: string;
  input_mode?: 'silent' | 'immediate';
}

// --- client → server ------------------------------------------------------------------------------------

export type ClientEvent =
  | { event_type: 'interaction.connect'; id: string }
  | { event_type: 'interaction.update'; tools?: LiveTool[] }
  | { event_type: 'interaction.complete' }
  | { event_type: 'interaction.cancel' }
  | { event_type: 'interaction.disconnect' }
  /** Base64 16 kHz, 16-bit, mono PCM. Must never stop on Duplex 1: silence is sent as zeros. */
  | { event_type: 'input.audio.append'; data: string }
  | { event_type: 'input.video.append'; mime_type: 'image/jpeg'; data: string; stream_id?: string }
  | { event_type: 'function_result'; call_id: string; name: string; is_error: boolean; result: unknown };

// --- server → client ------------------------------------------------------------------------------------

/** Cumulative counters on duration-billed models, reported on status updates and terminal events. */
export interface LiveUsage {
  total_audio_seconds?: number;
  total_audio_video_seconds?: number;
  total_standby_seconds?: number;
  total_input_tokens?: number;
  total_cached_tokens?: number;
  total_output_tokens?: number;
  total_thought_tokens?: number;
  total_tokens?: number;
}

export type InteractionStatus =
  | 'in_progress'
  | 'requires_action'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'incomplete'
  | 'budget_exceeded'
  | 'queued';

export type ServerEvent =
  | { event_type: 'interaction.created'; interaction_id?: string }
  | { event_type: 'interaction.connected' }
  | {
      event_type: 'interaction.status_update';
      interaction_id?: string;
      status?: InteractionStatus;
      usage?: LiveUsage;
    }
  | { event_type: 'interaction.requires_reconnection' }
  | { event_type: 'interaction.completed'; usage?: LiveUsage }
  | { event_type: 'interaction.cancelled'; usage?: LiveUsage }
  | { event_type: 'output.audio.start'; stream_id?: string; mime_type?: string }
  | { event_type: 'output.audio.append'; stream_id?: string; data?: string }
  | { event_type: 'output.audio.stop'; stream_id?: string }
  | {
      event_type: 'output.transcript.start';
      transcript_id?: string;
      source?: 'user' | 'model';
      stream_id?: string;
    }
  /** `text` is an incremental piece, not the whole line. An empty interim `text` retracts the pending guess. */
  | {
      event_type: 'output.transcript.delta';
      transcript_id?: string;
      transcription_type?: 'interim' | 'final';
      text?: string;
    }
  | { event_type: 'output.transcript.stop'; transcript_id?: string }
  | { event_type: 'function_call'; call_id?: string; name?: string; arguments?: Record<string, unknown> }
  | { event_type: 'media.standby' }
  | { event_type: 'media.active' }
  | { event_type: 'error'; error?: { code?: string; message?: string } };

/** An event this file does not name: `step.*` echoes and whatever the API adds next. Always safe to ignore. */
export interface UnknownServerEvent {
  event_type: string;
  [key: string]: unknown;
}

/** Decode one WebSocket text frame into its events. Throws on anything that is not the documented framing. */
export function decodeFrame(text: string): UnknownServerEvent[] {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new Error('Live frame is not valid JSON');
  }
  const list = isRecord(decoded) && Array.isArray(decoded['events']) ? decoded['events'] : [decoded];
  for (const event of list) {
    if (!isRecord(event) || typeof event['event_type'] !== 'string') {
      throw new Error('Live frame holds an event without an event_type');
    }
  }
  return list as UnknownServerEvent[];
}

/** A copy of an event that is safe to log: media payloads are replaced by their size. */
export function redactEvent(event: Record<string, unknown>): Record<string, unknown> {
  const type = event['event_type'];
  if (
    (type === 'input.audio.append' || type === 'output.audio.append' || type === 'input.video.append') &&
    typeof event['data'] === 'string'
  ) {
    return { ...event, data: `<${Buffer.byteLength(event['data'], 'base64')} bytes>` };
  }
  return event;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The WebSocket URL for a base URL: `https://host` → `wss://host/v1beta/interactions/live`. */
export function liveSocketUrl(baseUrl: string, apiVersion = LIVE_API_VERSION): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${apiVersion}/interactions/live`;
  return url.toString();
}

/** Published paid-tier prices, US dollars. Source: the model page's pricing table, 2026-12-24. */
export const DUPLEX_1_PRICES = {
  audioPerMinute: 0.09,
  audioVideoPerMinute: 0.105,
  standbyPerMinute: 0.02,
  thinkingInputPerMillion: 1.5,
  thinkingCachedPerMillion: 0.075,
  thinkingOutputPerMillion: 7.5,
} as const;

/** What a session has cost so far at list price. Thought tokens are billed as output. */
export function estimateDuplexCostUsd(usage: LiveUsage): number {
  const p = DUPLEX_1_PRICES;
  const cached = usage.total_cached_tokens ?? 0;
  const freshInput = Math.max(0, (usage.total_input_tokens ?? 0) - cached);
  const output = (usage.total_output_tokens ?? 0) + (usage.total_thought_tokens ?? 0);
  return (
    ((usage.total_audio_seconds ?? 0) / 60) * p.audioPerMinute +
    ((usage.total_audio_video_seconds ?? 0) / 60) * p.audioVideoPerMinute +
    ((usage.total_standby_seconds ?? 0) / 60) * p.standbyPerMinute +
    (freshInput / 1e6) * p.thinkingInputPerMillion +
    (cached / 1e6) * p.thinkingCachedPerMillion +
    (output / 1e6) * p.thinkingOutputPerMillion
  );
}
