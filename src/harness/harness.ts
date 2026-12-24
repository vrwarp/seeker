/**
 * Seeker on Pi Durable: the durable store, the follow task and the copilot behind one small class.
 *
 * Pi Durable (https://pi.dev/durable, package `@earendil-works/pi-durable`) commits conversations, tool calls,
 * tasks and application state to storage before anything is shown, and picks the work up after a crash. Seeker
 * uses it for three things: the state and record of a service (`records.ts`), the live follow task that resumes
 * where it stopped (`follow.ts`), and the operator's conversation with the copilot (`copilot.ts`).
 *
 * The package is marked experimental and its API "changes without notice between releases", so the version is
 * pinned exactly in package.json and everything Seeker uses of it is confined to this folder.
 */

import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
} from '@earendil-works/pi-durable';
import type { Engine } from '../engine/engine.ts';
import { createCopilotExtension } from './copilot.ts';
import { createFollowTask, type FollowHost, type FollowResult } from './follow.ts';
import { initialService, type RecordData, RecordEntry, ServiceDoc, type ServiceState } from './records.ts';

type Models = ReturnType<typeof createModels>;
type Conversation = Awaited<ReturnType<Harness['root']>>;
type Storage = Parameters<typeof Harness.open>[0];

export interface CopilotModel {
  /** A pi-ai provider id. `google` reads `GEMINI_API_KEY`. */
  provider: string;
  modelId: string;
}

export interface SeekerHarnessOptions {
  /** Path of the SQLite store, or `memory` for a store that lives and dies with the process. */
  store: string;
  host: FollowHost;
  /** The copilot's text model. Null: no copilot; following works the same. */
  copilot?: CopilotModel | null;
  /** Model access, when the caller builds it (tests use a scripted provider). */
  models?: Models;
  /** Failures inside the harness that did not fail a call: a faulted task, a broken hook. */
  onReport?: (kind: string, error: unknown) => void;
}

const context = BACKGROUND_CONTEXT;

export class SeekerHarness {
  readonly #harness: Harness;
  readonly #root: Conversation;
  readonly #followTask: ReturnType<typeof createFollowTask>;
  readonly #copilot: CopilotModel | null;
  #engine: Engine | null = null;
  #taskId: number | null = null;

  private constructor(
    harness: Harness,
    root: Conversation,
    followTask: ReturnType<typeof createFollowTask>,
    copilot: CopilotModel | null,
  ) {
    this.#harness = harness;
    this.#root = root;
    this.#followTask = followTask;
    this.#copilot = copilot;
  }

  static async open(options: SeekerHarnessOptions): Promise<SeekerHarness> {
    let self: SeekerHarness | null = null;
    const host: FollowHost = {
      buildEngine: (resume) => options.host.buildEngine(resume),
      onEngine: (engine) => {
        if (self) self.#engine = engine;
        options.host.onEngine?.(engine);
      },
    };
    const followTask = createFollowTask(host);
    const registry = createRegistry();
    registry.install(
      createCopilotExtension({
        engine: () => (self ? self.#engine : null),
        service: () => self!.service(),
        records: (limit) => self!.records(limit),
      }),
    );
    registry.install(defineExtension({ name: 'seeker-follow', tasks: [followTask] }));

    let models = options.models;
    if (!models) {
      models = createModels();
      if (options.copilot?.provider === 'google') {
        const { googleProvider } = await import('@earendil-works/pi-ai/providers/google');
        models.setProvider(googleProvider());
      }
    }

    let storage: Storage;
    if (options.store === 'memory') {
      storage = new MemoryStorage();
    } else {
      await mkdir(dirname(options.store), { recursive: true });
      const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
      storage = await openNodeSqliteStorage(options.store);
    }

    const harness = await Harness.open(
      storage,
      {
        models,
        registry,
        onReport: (report) => options.onReport?.(report.kind, report.error),
      },
      context,
    );
    const root = await harness.root(context);
    if (options.copilot) {
      await root.configure(
        { model: { provider: options.copilot.provider, modelId: options.copilot.modelId } },
        context,
      );
    }
    self = new SeekerHarness(harness, root, followTask, options.copilot ?? null);
    return self;
  }

  /** The engine of the live service, or null. */
  get engine(): Engine | null {
    return this.#engine;
  }

  get copilotEnabled(): boolean {
    return this.#copilot !== null;
  }

  /** The durable state of the service. */
  async service(): Promise<ServiceState> {
    // A document nothing has written yet reads as absent.
    const stored = await this.#harness.snapshot(ServiceDoc, this.#root.id, context);
    return (stored as ServiceState | undefined) ?? initialService();
  }

  /** The newest `limit` record lines, oldest first. */
  async records(limit = 50): Promise<RecordData[]> {
    const out: RecordData[] = [];
    let cursor: unknown;
    // Entries come newest first; the copilot's own messages are in the same conversation and are skipped.
    while (out.length < limit) {
      const page = await this.#root.entries({}, 100, cursor as never, context);
      for (const entry of page.items) {
        if (RecordEntry.is(entry) && entry.data) out.push(entry.data as RecordData);
        if (out.length >= limit) break;
      }
      cursor = (page as { next?: unknown }).next;
      if (!cursor || page.items.length === 0) break;
    }
    return out.reverse();
  }

  /**
   * Follow a service. If the store holds a service that was interrupted (the process died while it was live),
   * that one is resumed where it stood, unless `fresh` asks for a new start.
   */
  async follow(planTitle: string, options: { fresh?: boolean } = {}): Promise<{ resumed: boolean }> {
    const service = await this.service();
    if (service.status === 'live' && service.taskId !== null) {
      const existing = await this.#harness.getTask(service.taskId as never, context);
      const live = existing && existing.state.status !== 'terminal' && existing.state.status !== 'completing';
      if (live && !options.fresh) {
        this.#taskId = service.taskId;
        this.#harness.resume();
        return { resumed: true };
      }
      if (live) {
        await this.#harness.abortTask(service.taskId as never, context);
        await this.#harness.waitForTask(service.taskId as never, context).catch(() => undefined);
      }
    }
    const taskId = await this.#root.commit(
      (tx) =>
        tx.createTask(
          this.#followTask,
          { planTitle },
          { ownership: { kind: 'conversation' }, background: true },
        ),
      context,
    );
    this.#taskId = Number(taskId);
    this.#harness.resume();
    return { resumed: false };
  }

  /** Resolves when the service that `follow()` started or resumed has ended. Null when it was aborted. */
  async finished(): Promise<FollowResult | null> {
    if (this.#taskId === null) return null;
    const settled = await this.#harness.waitForTask(this.#taskId as never, context);
    const outcome = settled.state.outcome as {
      status: string;
      result?: unknown;
      error?: { message?: string };
    };
    if (outcome.status === 'completed') return outcome.result as FollowResult;
    if (outcome.status === 'failed' || outcome.status === 'faulted') {
      throw new Error(outcome.error?.message ?? 'The service could not be followed');
    }
    return null;
  }

  /** Put a question or request to the copilot and resolve with its answer. */
  async ask(question: string): Promise<string> {
    if (!this.#copilot)
      throw new Error('The copilot is not configured: set copilot.model in the configuration');
    const submission = await this.#root.submit({ type: 'input', content: question }, context);
    const settled = await submission.wait(context);
    if (settled.status !== 'done' || settled.type !== 'input') {
      const reason = 'reason' in settled && settled.reason ? String(settled.reason) : 'no answer';
      throw new Error(`The copilot did not answer: ${reason}`);
    }
    const answer = await this.#root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
    const message = answer?.model?.[0] as { content?: { type: string; text?: string }[] } | undefined;
    return (message?.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
      .trim();
  }

  /** Stop the live service, if any, and close the store. */
  async close(): Promise<void> {
    const engine = this.#engine;
    if (engine) {
      await engine.stop('stopped').catch(() => undefined);
      // Give the follow task the moment it needs to commit the service's end before the store closes.
      if (this.#taskId !== null) {
        await Promise.race([
          this.#harness.waitForTask(this.#taskId as never, context).catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      }
    }
    await this.#harness.close(context);
  }
}
