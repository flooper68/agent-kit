import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach } from 'vitest';
import { FileStore } from '../storage.js';
import { SessionService } from '../session-service.js';
import { ClaudeSdkProvider } from '../claude-sdk-provider.js';
import type { RealtimeEvent } from '../types.js';

describe.skipIf(process.env.AK_APPROVE_LIVE_HAIKU !== '1')(
  'AIProvider e2e',
  () => {
    let tempDir: string;

    afterEach(async () => {
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it(
      'sends a prompt to Haiku and persists events via SessionService',
      { timeout: 30_000 },
      async () => {
        tempDir = await mkdtemp(join(tmpdir(), 'ai-provider-e2e-'));
        const store = new FileStore(tempDir);

        const realtimeEvents: RealtimeEvent[] = [];
        const service = new SessionService({
          store,
          onRealtimeEvent: (event) => {
            realtimeEvents.push(event);
          },
        });
        await service.init();

        const session = await service.createSession();

        const provider = new ClaudeSdkProvider({
          prompt: 'Respond with exactly: hello',
          sessionId: session.id,
          sdkOptions: {
            model: 'claude-haiku-4-5-20251001',
            maxTurns: 1,
            permissionMode: 'plan',
          },
          onEvent: service.handleRealtimeEvent.bind(service),
        });

        await provider.run();

        // Verify realtime events include expected types
        const realtimeTypes = realtimeEvents.map((e) => e.type);
        expect(realtimeTypes).toContain('session_started');
        expect(realtimeTypes).toContain('message_start');
        expect(realtimeTypes).toContain('text_delta');
        expect(realtimeTypes).toContain('message_stop');
        expect(realtimeTypes).toContain('session_completed');

        // Verify stored events were persisted
        const events = await service.getEvents(session.id);
        expect(events.length).toBeGreaterThanOrEqual(2);

        // First event should be the user message
        const firstEvent = events[0]!;
        expect(firstEvent.type).toBe('message');
        expect(firstEvent.data).toMatchObject({
          role: 'user',
          content: 'Respond with exactly: hello',
        });

        // At least one assistant message with non-empty content
        const assistantEvents = events.filter(
          (e) => e.type === 'message' && e.data.role === 'assistant'
        );
        expect(assistantEvents.length).toBeGreaterThanOrEqual(1);
        const assistantMsg = assistantEvents[0]!;
        expect(assistantMsg.type).toBe('message');
        expect(
          (assistantMsg.data as { content: string }).content.length
        ).toBeGreaterThan(0);

        // Session should be completed
        const updatedSession = await service.getSession(session.id);
        expect(updatedSession.status).toBe('completed');

        // Files should exist on disk
        const eventFiles = await readdir(join(tempDir, 'events', session.id));
        expect(eventFiles.length).toBeGreaterThanOrEqual(2);

        const sessionFiles = await readdir(join(tempDir, 'sessions'));
        expect(sessionFiles).toContain(`${session.id}.json`);
      }
    );
  }
);
